import { randomUUID } from "node:crypto"
import { getErrorMessage } from "./errors"
import type { ProjectContext } from "./project/context"
import type { AgentManagerInMessage } from "./types"
import { sanitizeBranchName, versionedName } from "./branch-name"
import { resolveVersionModels, buildInitialMessages, type CreatedVersion } from "./multi-version"
import { prepareSession, removeWorktreeSnapshot, type LifecycleHost } from "./provider-lifecycle"
import { plan } from "./creation-plan"
import { Timing } from "./creation-timing"
import { Semaphore } from "./semaphore"
import type { WorktreeCreationFailure } from "./worktree-create"

const PROVISION_CONCURRENCY = 2

/**
 * Multi-version creation needs the lifecycle capabilities plus the branch
 * naming controller for the initial prompt and user-facing error reporting.
 */
export interface MultiVersionHost extends LifecycleHost {
  promptName: (input: { sessionID: string; text: string; providerID?: string; modelID?: string }) => void
  error: (message: string) => void
}

/**
 * Create N worktrees, provision their sessions with bounded concurrency, then
 * send each initial prompt as soon as that session is ready. State is reached
 * through the project context; everything else goes through the host.
 */
export async function createMultiVersion(
  ctx: ProjectContext,
  host: MultiVersionHost,
  msg: Extract<AgentManagerInMessage, { type: "agentManager.createMultiVersion" }>,
): Promise<boolean> {
  const text = msg.text?.trim() || undefined

  const worktreeName = msg.name?.trim() || undefined
  const agent = msg.agent
  const files = msg.files
  const baseBranch = msg.baseBranch
  const branchName = msg.branchName || undefined
  const requestId = msg.requestId

  const fallback = msg.providerID && msg.modelID ? { providerID: msg.providerID, modelID: msg.modelID } : undefined
  const resolved = resolveVersionModels(msg.modelAllocations, fallback, Number(msg.versions) || 1)
  const { models, versions, providerID, modelID } = resolved

  // Generate a shared group ID for multi-version worktrees
  const groupId = versions > 1 ? `grp-${randomUUID()}` : undefined

  host.log(
    `Creating ${versions} worktrees${models.length > 0 ? " (model comparison)" : ""}${text ? ` for: ${text.slice(0, 60)}` : ""}${groupId ? ` (group=${groupId})` : ""}`,
  )

  // Phase 1: finish every shared-repository Git mutation before setup scripts
  // or agents can run their own Git commands in the new worktrees.
  const created: CreatedVersion[] = []
  const failures: WorktreeCreationFailure[] = []

  const specs = Array.from({ length: versions }, (_, index) => {
    const version = versionedName(branchName || worktreeName, index, versions)
    // Display names retain automatic slugging; explicit Git branches stay literal.
    const branch = branchName ? version.branch : sanitizeBranchName(version.branch ?? "") || undefined
    return {
      checkoutId: randomUUID(),
      index,
      versions,
      groupId,
      baseBranch,
      branchName,
      worktreeName,
      branch,
      name: version.branch,
      label: version.label,
      requestId,
      models,
      providerID,
      modelID,
    }
  })

  // Notify webview that multi-version creation has started and reserve every slot in one message.
  host.post({
    type: "agentManager.multiVersionProgress",
    projectId: ctx.id,
    requestId,
    status: "creating",
    total: versions,
    completed: 0,
    groupId,
    pending: specs.map((spec) => ({
      checkoutId: spec.checkoutId,
      branch: spec.branch,
      label: spec.label ?? spec.name,
    })),
  })
  const failed = (spec: VersionSpec, error: unknown, worktreeId?: string) => {
    const message = getErrorMessage(error)
    host.log(`Version ${spec.index + 1} failed:`, error)
    host.post({
      type: "agentManager.worktreeSetup", status: "error", projectId: ctx.id,
      requestId, groupId, checkoutId: spec.checkoutId, worktreeId, message,
    })
  }

  // Only the first worktree that becomes ready in a multi-version run is eligible to take focus;
  // versions 2..N stay in the background so the view never bounces across them.
  let foregroundClaimed = false

  // Phase 2: Git creation is complete, so independent setup/session pipelines
  // can overlap without racing the shared worktree metadata mutation.
  const provision = async (version: PreparedVersion) => {
    const ready = await provisionVersion(
      ctx,
      host,
      version,
      () => {
        if (foregroundClaimed) return true
        foregroundClaimed = true
        return false
      },
      (session) =>
        sendInitialPrompt(
          host,
          ctx.id,
          session,
          models,
          { providerID, modelID },
          {
            text,
            command: msg.command,
            arguments: msg.arguments,
            agent,
            variant: msg.variant,
            files,
          },
        ),
    )
    if (!ready) return
    created.push(ready)

    host.post({
      type: "agentManager.multiVersionProgress",
      projectId: ctx.id,
      status: "creating",
      total: versions,
      completed: created.length,
      groupId,
    })
  }

  try {
    const prepared = await prepareVersions(host, specs, failures, failed)
    const gate = new Semaphore(PROVISION_CONCURRENCY)
    const results = await Promise.allSettled(prepared.map((version) => gate.run(() => provision(version))))
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        const version = prepared[index]!
        failed(version.spec, result.reason, version.wt.worktree.id)
      }
    })
  } finally {
    host.post({
      type: "agentManager.multiVersionProgress",
      projectId: ctx.id,
      requestId,
      status: "done",
      total: versions,
      completed: created.length,
      groupId,
    })
  }

  if (created.length === 0) {
    const failure = failures.find((item) => item.code === "no_commits")
    host.error(failure?.message ?? `Failed to create any of the ${versions} multi-version worktrees.`)
  }

  host.log(`Multi-version creation complete: ${created.length}/${versions} versions`)
  return created.length > 0
}

interface VersionSpec {
  checkoutId: string
  index: number
  versions: number
  groupId: string | undefined
  baseBranch: string | undefined
  branchName: string | undefined
  worktreeName: string | undefined
  branch: string | undefined
  name: string | undefined
  label: string | undefined
  requestId: string | undefined
  models: ReturnType<typeof resolveVersionModels>["models"]
  providerID: string | undefined
  modelID: string | undefined
}

interface PreparedVersion {
  spec: VersionSpec
  wt: NonNullable<Awaited<ReturnType<MultiVersionHost["createOnDisk"]>>>
}

/** Prepare Git checkouts serially; one failed checkout must not discard the others. */
async function prepareVersions(
  host: MultiVersionHost,
  specs: VersionSpec[],
  failures: WorktreeCreationFailure[],
  failed: (spec: VersionSpec, error: unknown) => void,
) {
  const prepared: PreparedVersion[] = []
  for (const spec of specs) {
    try {
      const version = await prepareVersion(host, spec, failures)
      if (version) prepared.push(version)
    } catch (error) {
      failed(spec, error)
    }
  }
  return prepared
}

/** Create one version's worktree while the shared-repository Git barrier is active. */
async function prepareVersion(
  host: MultiVersionHost,
  spec: VersionSpec,
  failures: WorktreeCreationFailure[],
): Promise<PreparedVersion | null> {
  host.log(`Creating worktree ${spec.index + 1}/${spec.versions}`)

  const wt = await host.createOnDisk({
    checkoutId: spec.checkoutId,
    requestId: spec.requestId,
    groupId: spec.groupId,
    baseBranch: spec.baseBranch,
    branchName: spec.branch,
    name: spec.name,
    label: spec.label,
    onError: (failure) => failures.push(failure),
  })
  if (!wt) {
    host.log(`Failed to create worktree for version ${spec.index + 1}`)
    return null
  }
  return { spec, wt }
}

/** Set up one prepared worktree, create its session, and expose it to the UI. */
async function provisionVersion(
  ctx: ProjectContext,
  host: MultiVersionHost,
  prepared: PreparedVersion,
  isBackground: () => boolean,
  initial: (created: CreatedVersion) => void,
): Promise<CreatedVersion | null> {
  const { spec, wt } = prepared
  const timing = Timing.start(`create ${wt.result.branch} v${spec.index + 1}`, host.log)
  const versionModel = spec.models[spec.index]
  const model =
    versionModel?.providerID && versionModel.modelID
      ? { providerID: versionModel.providerID, modelID: versionModel.modelID, variant: versionModel.variant }
      : spec.providerID && spec.modelID
        ? { providerID: spec.providerID, modelID: spec.modelID, variant: undefined }
        : undefined

  const provisioned = await prepareSession(
    plan({ setupScript: host.hasScript() }),
    async (early) => {
      await host.runSetup(wt.result.path, wt.result.branch, wt.worktree.id, early)
      timing.mark("setup")
    },
    () => host.createSession(wt.result.path, wt.result.branch, wt.worktree.id, timing, model, spec.requestId, spec.groupId),
  )
  const { session, ready, done } = provisioned
  if (!session) {
    await done
    let releasePtyCleanup: () => void
    try {
      releasePtyCleanup = await host.acquirePtyCleanup(wt.result.path)
    } catch (error) {
      host.log("Failed to remove worktree PTYs:", error)
      timing.mark("cleanup")
      timing.end()
      return null
    }
    try {
      await ctx.worktreeManager().removeWorktree(wt.result.path, wt.result.branch)
      await removeWorktreeSnapshot(host, ctx.root, wt.result.path)
      ctx.peekState()?.removeWorktree(wt.worktree.id)
      host.push()
    } catch (error) {
      host.log("Failed to remove worktree after session creation failed:", error)
    } finally {
      releasePtyCleanup()
    }
    host.log(`Failed to create session for version ${spec.index + 1}`)
    timing.mark("cleanup")
    timing.end()
    return null
  }

  const state = ctx.stateManager()
  state.addSession(session.id, wt.worktree.id)
  if (!spec.branchName && !spec.worktreeName && host.autoName().enabled) {
    state.armAutoName(wt.worktree.id, session.id)
  }
  timing.mark("state")

  host.register(session.id, wt.result.path)
  host.notifyReady(session.id, wt.result, wt.worktree.id, isBackground(), spec.requestId)
  timing.mark("ready")

  // Set the per-version model immediately so the UI selector reflects
  // the correct model as soon as the worktree appears, before Phase 2.
  // Uses a dedicated message type to avoid clearing the busy state.
  const earlyProviderID = versionModel?.providerID ?? spec.providerID
  const earlyModelID = versionModel?.modelID ?? spec.modelID
  if (earlyProviderID && earlyModelID) {
    host.post({
      type: "agentManager.setSessionModel",
      projectId: ctx.id,
      sessionId: session.id,
      providerID: earlyProviderID,
      modelID: earlyModelID,
    })
  }

  const result: CreatedVersion = {
    worktreeId: wt.worktree.id,
    sessionId: session.id,
    path: wt.result.path,
    branch: wt.result.branch,
    parentBranch: wt.result.parentBranch,
    versionIndex: spec.index,
  }
  await ready
  try {
    initial(result)
  } finally {
    await done
  }
  timing.end()
  host.log(`Version ${spec.index + 1} worktree ready: session=${session.id}`)

  return result
}

/** Send one version's initial prompt as soon as its session is ready. */
function sendInitialPrompt(
  host: MultiVersionHost,
  projectId: string,
  created: CreatedVersion,
  models: VersionSpec["models"],
  resolved: { providerID: string | undefined; modelID: string | undefined },
  input: {
    text: string | undefined
    command: string | undefined
    arguments: string | undefined
    agent: string | undefined
    variant: string | undefined
    files: Extract<AgentManagerInMessage, { type: "agentManager.createMultiVersion" }>["files"]
  },
): void {
  const initial = buildInitialMessages(
    [created],
    models,
    resolved,
    input.text,
    input.agent,
    input.variant,
    input.files,
    input.command ? { command: input.command, arguments: input.arguments ?? "" } : undefined,
  )
  const msg = initial[0]!
  if (input.text) {
    host.log(`Sending initial message to version ${created.versionIndex + 1} (session=${msg.sessionId})`)
    host.promptName({
      sessionID: msg.sessionId,
      text: input.text,
      providerID: msg.providerID,
      modelID: msg.modelID,
    })
  }
  host.post({ type: "agentManager.sendInitialMessage", projectId, ...msg })
}

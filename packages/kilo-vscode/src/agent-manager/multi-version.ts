import { MAX_MULTI_VERSIONS } from "./constants"

/** A configured worktree launch. Only a single, user-assigned worker has a parent. */
export interface CreateMultiVersionRequest {
  type: "agentManager.createMultiVersion"
  parentSessionId?: string
  projectId?: string
  text?: string
  /** Server command to execute as the first prompt instead of `text`. */
  command?: string
  arguments?: string
  name?: string
  versions: number
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: InitialFile[]
  baseBranch?: string
  branchName?: string
  modelAllocations?: ModelAllocation[]
  requestId?: string
}

export interface ModelAllocation {
  providerID: string
  modelID: string
  count: number
  variant?: string
}

interface ModelRef {
  providerID: string
  modelID: string
  variant?: string
}

/**
 * Expand model allocations into a flat per-version model list,
 * compute the final version count, and derive the fallback model.
 *
 * Pure function — no vscode imports.
 */
export function resolveVersionModels(
  allocations: ModelAllocation[] | undefined,
  fallback: ModelRef | undefined,
  requested: number,
): {
  models: Array<ModelRef | undefined>
  versions: number
  providerID: string | undefined
  modelID: string | undefined
} {
  const models: Array<ModelRef | undefined> = []
  if (allocations && allocations.length > 0) {
    for (const alloc of allocations) {
      const clamped = Math.min(Math.max(Math.floor(alloc.count) || 0, 0), MAX_MULTI_VERSIONS)
      for (let c = 0; c < clamped; c++) {
        models.push({ providerID: alloc.providerID, modelID: alloc.modelID, variant: alloc.variant })
      }
      if (models.length >= MAX_MULTI_VERSIONS) break
    }
  }

  const compare = models.length > 0
  const versions = compare
    ? Math.min(models.length, MAX_MULTI_VERSIONS)
    : Math.min(Math.max(requested, 1), MAX_MULTI_VERSIONS)

  return {
    models,
    versions,
    providerID: compare ? undefined : fallback?.providerID,
    modelID: compare ? undefined : fallback?.modelID,
  }
}

export interface CreatedVersion {
  worktreeId: string
  sessionId: string
  path: string
  branch: string
  parentBranch: string
  versionIndex: number
}

/** A file of a new worktree's first prompt. An `@` mention keeps its name and span for the transcript. */
export type InitialFile = {
  mime: string
  url: string
  name?: string
  mention?: { start: number; end: number; text: string }
}

export interface InitialMessage {
  sessionId: string
  worktreeId: string
  text?: string
  command?: string
  arguments?: string
  providerID?: string
  modelID?: string
  agent?: string
  variant?: string
  files?: InitialFile[]
}

/**
 * Build the list of initial messages to send for each created version.
 *
 * Pure function — no vscode imports.
 */
export function buildInitialMessages(
  created: CreatedVersion[],
  models: Array<ModelRef | undefined>,
  fallback: { providerID?: string; modelID?: string },
  prompt?: string,
  agent?: string,
  variant?: string,
  files?: InitialFile[],
  command?: { command: string; arguments: string },
): InitialMessage[] {
  return created.map((entry) => {
    const model = models[entry.versionIndex]
    const pid = model?.providerID ?? fallback.providerID
    const mid = model?.modelID ?? fallback.modelID
    const msg: InitialMessage = {
      sessionId: entry.sessionId,
      worktreeId: entry.worktreeId,
      providerID: pid,
      modelID: mid,
      agent,
      // A per-allocation effort pick wins even when preparing an empty session.
      variant: model?.variant ?? variant,
    }
    if (command) {
      msg.command = command.command
      msg.arguments = command.arguments
      msg.files = files
    } else if (prompt) {
      msg.text = prompt
      msg.files = files
    }
    return msg
  })
}

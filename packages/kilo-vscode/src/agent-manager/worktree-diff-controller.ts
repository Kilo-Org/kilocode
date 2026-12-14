import { SourceController } from "../diff/SourceController"
import { resolveLocalDiffTarget } from "../diff/shared/target"
import { WorktreeDiffReverter, type StatusResolver } from "../diff/shared/reverter"
import type { PanelContext } from "../diff/context"
import type { DiffFile } from "../diff/types"
import type { DiffSource } from "../diff/sources/types"
import type { DiffSourceCatalog } from "../diff/sources/catalog"
import type { ApplyConflict, GitOps } from "./GitOps"
import { shouldStopDiffPolling } from "./delete-worktree"
import type { ManagedSession, WorktreeStateManager } from "./WorktreeStateManager"
import { comparisonBase, remoteRef } from "./worktree-base"
import { parseDiffId, scopeToSourceId } from "./diff-scope"
import type { AgentManagerOutMessage, WorktreeDiffEntry } from "./types"
import { watchWorktreeDiff } from "./worktree-diff-watch"

const LOCAL_DIFF_ID = "local" as const

type Target = { sessionId: string; directory: string; baseBranch: string }

type AgentManagerDiffFile = DiffFile & WorktreeDiffEntry

export interface WorktreeDiffControllerContext {
  getState: () => WorktreeStateManager | undefined
  getRoot: () => string | undefined
  getStateReady: () => Promise<void> | undefined
  /** Builds the underlying per-scope diff sources (workspace/staged/unstaged/session). */
  catalog: DiffSourceCatalog
  /** Shared git ops, injected into sources so they don't spawn their own channels. */
  git: GitOps
  /** In-process single-file diff (replaces client.worktree.diffFile). Used by revert. */
  localDiffFile: (dir: string, base: string, file: string) => Promise<WorktreeDiffEntry | null>
  post: (msg: AgentManagerOutMessage) => void
  log: (...args: unknown[]) => void
  projectId?: () => string | undefined
}

export class WorktreeDiffController {
  private readonly controller: SourceController
  private target: Target | undefined
  private applying: string | undefined
  /** Intended watch mode, including while resolving or hidden. */
  private poll = false
  private id: string | undefined
  private owner: string | undefined
  private generation = 0
  private watcher: AbortController | undefined
  private localBase: string | undefined
  private readonly sourceOwners = new WeakMap<DiffSource, string | undefined>()

  /** Directory of the active diff source: its session's worktree, or the context worktree. */
  public activeDirectory(): string | undefined {
    const id = this.controller.currentId
    if (!id) return undefined
    const { ctx, scope, sessionId } = parseDiffId(id)
    const state = this.ctx.getState()
    if (scope === "turn" || scope === "session") {
      const session = sessionId ? state?.getSession(sessionId) : undefined
      const worktree = session?.worktreeId ? state?.getWorktree(session.worktreeId) : undefined
      if (worktree?.path) return worktree.path
    }
    return (ctx === LOCAL_DIFF_ID ? undefined : state?.getWorktree(ctx)?.path) ?? this.ctx.getRoot()
  }

  constructor(
    private readonly ctx: WorktreeDiffControllerContext,
    private readonly watch = watchWorktreeDiff,
  ) {
    this.controller = new SourceController(
      (id, ctx) => this.source(id, ctx),
      () => [],
      (msg) => this.ctx.post(msg as AgentManagerOutMessage),
      {
        available: (_, sessionId) => ({
          type: "agentManager.worktreeDiffLoading",
          projectId: this.owner,
          sessionId,
          loading: true,
          reset: true,
        }),
        loading: (source, loading) => ({
          type: "agentManager.worktreeDiffLoading",
          projectId: this.owner,
          sessionId: source.descriptor.id,
          loading,
        }),
        notice: (source, notice) => ({
          type: "agentManager.worktreeDiffNotice",
          projectId: this.owner,
          sessionId: source.descriptor.id,
          notice,
        }),
        diffs: (source, diffs) => ({
          type: "agentManager.worktreeDiff",
          projectId: this.owner,
          sessionId: source.descriptor.id,
          diffs: diffs as AgentManagerDiffFile[],
        }),
        diffFile: (source, file, diff) => ({
          type: "agentManager.worktreeDiffFile",
          projectId: this.owner,
          sessionId: source?.descriptor.id ?? "",
          file,
          diff: diff as AgentManagerDiffFile | null,
        }),
        revertFileResult: (source, file, result) => ({
          type: "agentManager.revertWorktreeFileResult",
          projectId: source && this.sourceOwners.get(source),
          sessionId: source?.descriptor.id ?? "",
          file,
          status: result.ok ? "success" : "error",
          message: result.message,
        }),
        unsupportedRevert: (source, file) => ({
          type: "agentManager.revertWorktreeFileResult",
          projectId: this.owner,
          sessionId: source?.descriptor.id ?? "",
          file,
          status: "error",
          message: "Revert is not supported for the current source",
        }),
      },
    )
    this.controller.setContext({ workspaceRoot: this.ctx.getRoot() })
  }

  public shouldStopForWorktree(path: string, sessions: ManagedSession[]): boolean {
    // The parsed context id is a worktree id (or `local`), so the
    // orphaned-session check matches sessions of the deleted worktree.
    const current = this.controller.currentId
    const ctxId = current ? parseDiffId(current).ctx : undefined
    return shouldStopDiffPolling(path, sessions, this.target, ctxId)
  }

  public async apply(worktreeId: string, value?: unknown): Promise<void> {
    if (this.applying) {
      this.postApplyResult(worktreeId, "error", "Another apply operation is already in progress")
      return
    }

    const files = selectedDiffFiles(value)
    if (files && files.length === 0) {
      this.postApplyResult(worktreeId, "error", "Select at least one file to apply")
      return
    }

    const state = this.ctx.getState()
    const root = this.ctx.getRoot()
    if (!state || !root) {
      this.postApplyResult(worktreeId, "error", "Open a git repository to apply changes")
      return
    }

    const worktree = state.getWorktree(worktreeId)
    if (!worktree) {
      this.postApplyResult(worktreeId, "error", "Worktree not found")
      return
    }

    this.applying = worktreeId

    try {
      this.postApplyResult(worktreeId, "checking", "Checking for conflicts...")
      const patch = await this.ctx.git.buildWorktreePatch(worktree.path, comparisonBase(worktree), files)

      if (!patch.trim()) {
        this.postApplyResult(worktreeId, "success", "No changes to apply")
        return
      }

      const check = await this.ctx.git.checkApplyPatch(root, patch)
      if (!check.ok) {
        this.postApplyResult(worktreeId, "conflict", check.message, check.conflicts)
        return
      }

      this.postApplyResult(worktreeId, "applying", "Applying changes to local branch...")
      const applied = await this.ctx.git.applyPatch(root, patch)
      if (!applied.ok) {
        const conflict = applied.conflicts.length > 0
        const status = conflict ? "conflict" : "error"
        this.postApplyResult(worktreeId, status, applied.message, applied.conflicts)
        return
      }

      this.postApplyResult(worktreeId, "success", "Applied worktree changes to local branch")
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.ctx.log("Failed to apply worktree diff:", msg)
      this.postApplyResult(worktreeId, "error", msg)
    } finally {
      this.applying = undefined
    }
  }

  public async revert(id: string, file: string): Promise<void> {
    if (!file) return
    const owner = this.ctx.projectId?.()
    if (this.controller.currentId !== id || this.owner !== owner) {
      const result = await this.revertFile(id, file)
      this.postRevertResult(owner, id, file, result)
      return
    }
    await this.controller.revertFile(file)
  }

  public async request(id: string): Promise<void> {
    if (this.controller.currentId !== id || this.owner !== this.ctx.projectId?.()) {
      await this.activate(id, false, true)
      return
    }
    await this.controller.refresh()
  }

  public async requestFile(id: string, file: string): Promise<void> {
    if (!file || this.controller.currentId !== id || this.owner !== this.ctx.projectId?.()) return
    await this.controller.requestFile(file)
  }

  public start(id: string): void {
    if (this.controller.isPolling && this.id === id && this.owner === this.ctx.projectId?.()) return
    this.ctx.log(`Starting diff polling for ${id}`)
    void this.activate(id, true, true)
  }

  public async setVisible(visible: boolean): Promise<void> {
    await this.controller.setVisible(visible)
  }

  public stop(): void {
    this.generation++
    this.controller.stop()
    this.watcher?.abort()
    this.watcher = undefined
    this.target = undefined
    this.poll = false
    this.id = undefined
    this.owner = undefined
  }

  /**
   * Set or clear the comparison base for a context (worktree or local),
   * then re-activate the current source so it refetches against the new base.
   * Passing undefined clears the override and falls back to the recorded parent.
   */
  public async setBase(id: string, branch: string | undefined): Promise<void> {
    const { ctx } = parseDiffId(id)
    if (ctx === LOCAL_DIFF_ID) this.localBase = branch
    else this.ctx.getState()?.setDiffBase(ctx, branch)
    // Nothing to rebuild when the context isn't active; the override is
    // picked up the next time start()/request() resolves it.
    if (this.id !== id || this.owner !== this.ctx.projectId?.()) return
    // Route through activate() so the base is re-resolved and pushed via
    // setContext() — SourceController.reactivate() alone would rebuild the
    // source against the stale context captured by the last activate(). The
    // recorded poll intent preserves watch mode even when the initial fetch
    // is still in flight (isPolling only turns true once it resolves).
    await this.activate(id, this.poll, true)
  }

  /** Branch picker data for a context's directory, using any active override. */
  public async branches(id: string) {
    await this.ready("stateReady rejected, continuing diff branches resolve:")
    const { ctx } = parseDiffId(id)
    if (ctx === LOCAL_DIFF_ID) return this.ctx.catalog.listWorkspaceBranches(this.localBase, this.ctx.getRoot())
    const wt = this.ctx.getState()?.getWorktree(ctx)
    if (wt) return this.ctx.catalog.listWorkspaceBranches(wt.diffBase, wt.path, remoteRef(wt))
  }

  private async activate(id: string, poll: boolean, fetch: boolean): Promise<void> {
    this.stop()
    const generation = this.generation
    this.poll = poll
    this.id = id
    const owner = this.ctx.projectId?.()
    this.owner = owner
    const current = () => this.generation === generation && this.ctx.projectId?.() === owner
    await this.ready("stateReady rejected, continuing diff activate:")
    if (!current()) return
    const { ctx, scope } = parseDiffId(id)
    const resolved = await this.resolve(ctx)
    if (!current()) return
    this.target = resolved ? { sessionId: id, ...resolved } : undefined
    // Index scopes do not need a comparison branch (e.g. on detached HEAD).
    const dir =
      resolved?.directory ??
      (ctx === LOCAL_DIFF_ID && (scope === "staged" || scope === "unstaged") ? this.ctx.getRoot() : undefined)
    // Clear any stale source notice up front; sources only push a notice when
    // one is active, so a swap away from a noticing source must reset it.
    this.ctx.post({
      type: "agentManager.worktreeDiffNotice",
      projectId: this.owner,
      sessionId: id,
      notice: undefined,
    })
    this.controller.setContext({
      workspaceRoot: this.ctx.getRoot(),
      dir,
      // The resolved base already bakes in any comparison override (see
      // resolve()), so pass it as the explicit base and leave
      // baseBranchOverride unset to avoid double resolution.
      baseBranch: resolved?.baseBranch,
      // Agent Manager always knows its intended directory (LOCAL resolves to
      // the root). Never fall back to the workspace root for an unresolvable
      // worktree context — return an empty diff instead.
      strictDir: true,
      git: this.ctx.git,
      log: (...args) => this.ctx.log(...args),
    })
    const active = this.controller.activate(id, { poll, fetch })
    if (poll && dir && scope !== "session" && scope !== "turn") {
      this.watcher = new AbortController()
      void this.watch(
        this.ctx.git,
        dir,
        this.watcher.signal,
        () => {
          if (current()) void this.controller.invalidate()
        },
        this.ctx.log,
      ).catch((error) => this.ctx.log("Unable to watch diff; using polling", error))
    }
    await active
  }

  private async resolve(ctxId: string): Promise<{ directory: string; baseBranch: string } | undefined> {
    if (ctxId === LOCAL_DIFF_ID) return await this.resolveLocal()
    const state = this.ctx.getState()
    if (!state) {
      this.ctx.log(`resolveDiffTarget: no state manager for context ${ctxId}`)
      return undefined
    }

    // The context is the worktree itself (the sidebar selection), not one of
    // its sessions — resolution survives session churn inside the worktree.
    const worktree = state.getWorktree(ctxId)
    if (!worktree) {
      this.ctx.log(`resolveDiffTarget: worktree ${ctxId} not found`)
      return undefined
    }
    return { directory: worktree.path, baseBranch: comparisonBase(worktree) }
  }

  private async resolveLocal(): Promise<{ directory: string; baseBranch: string } | undefined> {
    const root = this.ctx.getRoot()
    if (!root) return undefined
    const override = this.localBase
    if (override) {
      return { directory: root, baseBranch: override }
    }
    return await resolveLocalDiffTarget(this.ctx.git, (...args) => this.ctx.log(...args), root)
  }

  private async ready(msg: string): Promise<void> {
    await this.ctx.getStateReady()?.catch((err) => this.ctx.log(msg, err))
  }

  /**
   * Build the active source for a composite id by delegating to the catalog.
   * The composite id (`ctx#scope`, or `ctx#session:<sid>` for the session
   * scope) is preserved as the descriptor id so the webview keys diff data by
   * context+scope. Context resolution (dir/base) already happened in
   * activate() and is carried by the PanelContext.
   */
  private source(id: string, panelCtx: PanelContext): DiffSource {
    const { ctx, scope, sessionId, turnId } = parseDiffId(id)
    const built = this.ctx.catalog.build(scopeToSourceId(scope, ctx, sessionId, turnId), panelCtx)
    const source = {
      ...built,
      descriptor: { ...built.descriptor, id },
    }
    this.sourceOwners.set(source, this.owner)
    return source
  }

  private async revertFile(id: string, file: string): Promise<{ ok: boolean; message: string }> {
    await this.ready("stateReady rejected, continuing revert resolve:")
    const { ctx } = parseDiffId(id)
    const target = await this.resolve(ctx)
    if (!target) return { ok: false, message: "Could not resolve diff target" }

    try {
      const status: StatusResolver = async (current, item) => {
        const diff = await this.ctx.localDiffFile(current.directory, current.baseBranch, item)
        return diff?.status
      }
      const diff = new WorktreeDiffReverter(this.ctx.git, status, (...args) => this.ctx.log(...args))
      return await diff.revertFile(target, file)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.ctx.log("Failed to revert worktree file:", msg)
      return { ok: false, message: msg }
    }
  }

  private postRevertResult(
    projectId: string | undefined,
    sessionId: string,
    file: string,
    result: { ok: boolean; message: string },
  ): void {
    this.ctx.post({
      type: "agentManager.revertWorktreeFileResult",
      projectId,
      sessionId,
      file,
      status: result.ok ? "success" : "error",
      message: result.message,
    })
  }

  private postApplyResult(
    worktreeId: string,
    status: "checking" | "applying" | "success" | "conflict" | "error",
    message: string,
    conflicts?: ApplyConflict[],
  ): void {
    this.ctx.post({
      type: "agentManager.applyWorktreeDiffResult",
      projectId: this.owner,
      worktreeId,
      status,
      message,
      conflicts,
    })
  }
}

function selectedDiffFiles(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return [
    ...new Set(value.filter((file): file is string => typeof file === "string").map((file) => file.trim())),
  ].filter((file) => file.length > 0)
}

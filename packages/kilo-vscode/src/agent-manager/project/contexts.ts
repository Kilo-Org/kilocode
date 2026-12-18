/**
 * ProjectContexts — coordinator owning all ProjectContext instances for one panel.
 *
 * Derives the pinned context from the current workspace root, creates registry
 * project contexts on demand (expand/select), tracks which project is active
 * and which are expanded, and serializes snapshots for the webview. See
 * ./context.ts for the per-repository lifecycle policy.
 */

import * as fs from "fs"
import * as path from "path"
import { canonicalizePath, projectIdFor, resolveCheckout, resolveProjectRoot, samePath } from "./paths"
import { runner } from "./prepare"
import type { GitOps } from "../GitOps"
import { isRestrictedRoot } from "../home-workspace"
import type { StoredProject } from "./registry"
import { ProjectContext, type ProjectContextDeps } from "./context"
import { avatar } from "./avatar"

/** Serializable project description for the webview. */
export interface ProjectSnapshot {
  id: string
  root: string
  label: string
  pinned: boolean
  active: boolean
  expanded: boolean
  initialized: boolean
  missing: boolean
  restricted?: boolean
  /** Organization avatar URL derived from the GitHub origin remote. */
  avatar?: string
}

interface ContextsOptions {
  /** Current VS Code workspace root; may change when workspace folders change. */
  workspaceRoot: () => string | undefined
  registry: {
    list(): StoredProject[]
    get(id: string): StoredProject | undefined
    expanded?(id: string): boolean | undefined
  }
  remove?: (id: string) => void
  /** Called when a project avatar finished downloading. */
  changed?: () => void
  deps: ProjectContextDeps
}

export class ProjectContexts {
  private readonly contexts = new Map<string, ProjectContext>()
  private activeId: string | undefined
  private readonly expansion = new Map<string, boolean>()

  constructor(private readonly opts: ContextsOptions) {}

  /** The pinned workspace project, derived lazily from the current workspace root. */
  pinned(): ProjectContext | undefined {
    const root = this.opts.workspaceRoot()
    if (!root) return undefined
    const canonical = canonicalizePath(root)
    return this.ensure(projectIdFor(canonical), canonical, true)
  }

  private ensure(id: string, root: string, pinned: boolean): ProjectContext {
    let ctx = this.contexts.get(id)
    if (!ctx) {
      ctx = new ProjectContext(id, root, pinned, this.opts.deps)
      this.contexts.set(id, ctx)
    }
    return ctx
  }

  /** Resolve any known project id to a context, creating it on demand. */
  private resolveCtx(id: string): ProjectContext | undefined {
    const existing = this.contexts.get(id)
    if (existing) return existing
    const pinned = this.pinned()
    if (pinned?.id === id) return pinned
    const stored = this.opts.registry.get(id)
    if (!stored) return undefined
    return this.ensure(stored.id, stored.root, false)
  }

  /** The active context. Defaults to the pinned project, or the first registry project without a workspace. */
  active(): ProjectContext | undefined {
    if (this.activeId) return this.contexts.get(this.activeId)
    const pinned = this.pinned()
    if (pinned) {
      this.activeId = pinned.id
      this.rememberExpansion(pinned.id, true)
      return pinned
    }
    const first = this.opts.registry.list().at(0)
    if (!first) return undefined
    const ctx = this.ensure(first.id, first.root, false)
    this.activeId = ctx.id
    this.rememberExpansion(ctx.id, false)
    return ctx
  }

  get(id: string): ProjectContext | undefined {
    return this.contexts.get(id)
  }

  values(): IterableIterator<ProjectContext> {
    return this.contexts.values()
  }

  /** The context that owns a directory: its root or one of its worktree paths. */
  byDirectory(dir: string): ProjectContext | undefined {
    for (const ctx of this.contexts.values()) {
      if (samePath(ctx.root, dir)) return ctx
      const state = ctx.peekState()
      if (state?.getWorktrees().some((wt) => wt.path && samePath(wt.path, dir))) return ctx
    }
    return undefined
  }

  /** A worktree start must have one owner, including projects not yet expanded in this panel. */
  async worktreeCaller(dir: string, git: GitOps): Promise<ProjectContext | undefined> {
    if (!path.isAbsolute(dir) || isRestrictedRoot(dir)) return undefined
    const run = runner(git)
    const checkout = await resolveCheckout(dir, run)
    if (!checkout) return undefined
    // Registry entries use the primary checkout. The pinned workspace can itself be a linked checkout.
    const pinned = this.pinned()
    if (pinned && samePath(pinned.root, checkout.root)) return pinned
    const owners = this.opts.registry
      .list()
      .filter((project) => samePath(project.root, checkout.primary) && project.id !== pinned?.id)
    if (owners.length && samePath(checkout.primary, checkout.root)) {
      return owners.length === 1 ? this.resolveCtx(owners[0]!.id) : undefined
    }
    const primary =
      pinned &&
      (samePath(pinned.root, checkout.primary) ? checkout.primary : await resolveProjectRoot(pinned.root, run))
    if (pinned && primary && samePath(primary, checkout.primary)) {
      if (!owners.length) return pinned
      const managed = [pinned, ...owners].filter((p) => this.get(p.id)?.peekState()?.findWorktreeByPath(checkout.root))
      return managed.length === 1 ? this.resolveCtx(managed[0]!.id) : undefined
    }
    return owners.length === 1 ? this.resolveCtx(owners[0]!.id) : undefined
  }

  /** The context whose state owns the worktree id. */
  byWorktree(id: string): ProjectContext | undefined {
    for (const ctx of this.contexts.values()) {
      if (ctx.peekState()?.getWorktree(id)) return ctx
    }
    return undefined
  }

  /** The context whose live session list contains the session. */
  byLiveSession(id: string): ProjectContext | undefined {
    for (const ctx of this.contexts.values()) {
      if (ctx.hasLiveSession(id)) return ctx
    }
    return undefined
  }

  /** Resolve any known project id to a context without activating it. */
  resolve(id: string): ProjectContext | undefined {
    return this.resolveCtx(id)
  }

  isActive(id: string): boolean {
    return this.active()?.id === id
  }

  isExpanded(id: string): boolean {
    const value = this.expansion.get(id)
    if (value !== undefined) return value
    const stored = this.opts.registry.expanded?.(id)
    if (stored !== undefined) return stored
    const root = this.opts.workspaceRoot()
    return root !== undefined && projectIdFor(canonicalizePath(root)) === id
  }

  /** Make a project the active context and expand it. Returns undefined when not allowed. */
  activate(id: string): ProjectContext | undefined {
    const ctx = this.resolveCtx(id)
    if (!ctx) return undefined
    this.activeId = id
    this.rememberExpansion(id, false)
    return ctx
  }

  /** Expand a project without activating it. Returns undefined when not allowed. */
  expand(id: string): ProjectContext | undefined {
    const ctx = this.resolveCtx(id)
    if (!ctx) return undefined
    this.expansion.set(id, true)
    return ctx
  }

  collapse(id: string): void {
    this.expansion.set(id, false)
    if (this.isActive(id)) return
    this.contexts.get(id)?.suspend()
  }

  /** Remove a non-pinned project context. Falls back to the pinned project when it was active. */
  async remove(id: string): Promise<boolean> {
    const ctx = this.contexts.get(id)
    if (!ctx || ctx.pinned) return false
    this.expansion.delete(id)
    if (this.activeId === id) this.activeId = undefined
    this.contexts.delete(id)
    this.opts.remove?.(id)
    await ctx.dispose()
    return true
  }

  /**
   * Re-derive the pinned project after workspace folder changes. Disposes the
   * old pinned context so cached services can never mix two roots. Returns
   * true when the active context may have changed.
   */
  syncPinned(): boolean {
    const root = this.opts.workspaceRoot()
    const next = root ? projectIdFor(canonicalizePath(root)) : undefined
    const current = [...this.contexts.values()].find((ctx) => ctx.pinned)?.id
    if (current === next) return false
    for (const [id, ctx] of [...this.contexts]) {
      if (!ctx.pinned) continue
      this.contexts.delete(id)
      this.expansion.delete(id)
      if (this.activeId === id) this.activeId = undefined
      this.opts.remove?.(id)
      ctx.suspend()
      void ctx.dispose()
    }
    return true
  }

  /** Serializable snapshots for the webview: pinned first, then registry order. */
  snapshots(): ProjectSnapshot[] {
    const out: ProjectSnapshot[] = []
    const pinned = this.pinned()
    if (pinned) out.push(this.snapshot(pinned, undefined))
    for (const stored of this.opts.registry.list()) {
      if (pinned?.id === stored.id) continue
      out.push(this.snapshot(this.contexts.get(stored.id), stored))
    }
    return out
  }

  private snapshot(ctx: ProjectContext | undefined, stored: StoredProject | undefined): ProjectSnapshot {
    const id = ctx?.id ?? stored!.id
    const root = ctx?.root ?? stored!.root
    const pinned = ctx?.pinned ?? false
    const missing = ctx ? ctx.missing() : !(this.opts.deps.exists ?? fs.existsSync)(root)
    const restricted = isRestrictedRoot(root)
    return {
      id,
      root,
      label: stored?.label || path.basename(root) || root,
      pinned,
      active: this.isActive(id),
      expanded: !missing && this.isExpanded(id),
      initialized: ctx?.loaded ?? false,
      missing,
      restricted,
      avatar:
        missing || restricted ? undefined : avatar(root, () => this.opts.changed?.(), this.opts.deps.log),
    }
  }

  private rememberExpansion(id: string, fallback: boolean): void {
    if (this.expansion.has(id)) return
    this.expansion.set(id, this.opts.registry.expanded?.(id) ?? fallback)
  }

  async dispose(): Promise<void> {
    for (const ctx of this.contexts.values()) {
      this.opts.remove?.(ctx.id)
      await ctx.dispose()
    }
    this.contexts.clear()
    this.expansion.clear()
    this.activeId = undefined
  }
}

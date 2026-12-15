/**
 * WorktreeStateManager - Centralized persistent state for agent manager worktrees and sessions.
 *
 * Persists to `.kilo2/agent-manager.json`. Decouples worktrees from sessions
 * (many sessions per worktree) and provides CRUD operations for both.
 *
 * Data model:
 * - Worktree: a git worktree with branch, path, parentBranch (bare), remote
 * - ManagedSession: a server session ID associated with a worktree (or null for local)
 */

import * as path from "path"
import * as fs from "fs"
import { pathKey } from "./project/paths"
import type { SidebarTarget } from "./project/route"
import { validTarget, type FreedChild, type ManagedSession, type Section, type Worktree } from "./worktree-state-types"

export type { FreedChild, ManagedSession, Section, Worktree } from "./worktree-state-types"

interface StateFile {
  version?: number
  worktrees: Record<string, Omit<Worktree, "id">>
  sessions: Record<string, Omit<ManagedSession, "id">>
  freed?: Record<string, FreedChild>
  closedSessions?: Record<string, string | null>
  sections?: Record<string, Omit<Section, "id">>
  tabOrder?: Record<string, string[]>
  pinnedTabs?: Record<string, string[]>
  worktreeOrder?: string[]
  sessionsCollapsed?: boolean
  sidebarCollapsed?: boolean
  reviewDiffStyle?: "unified" | "split"
  defaultBaseBranch?: string
  activeTarget?: SidebarTarget
}

export type StateLoadStatus = "loaded" | "missing" | "failed"

export interface StateLoadResult extends MigrationResult {
  status: StateLoadStatus
}

import { KILO_DIR, STATE_DIR, migrateAgentManagerData, type MigrationResult } from "./constants"

const STATE_FILE = "agent-manager.json"
const STATE_VERSION = 1
const CLOSED_LIMIT = 1_000

let counter = 0

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${++counter}`
}

export class WorktreeStateManager {
  private readonly file: string
  private worktrees = new Map<string, Worktree>()
  private sessions = new Map<string, ManagedSession>()
  private freed = new Map<string, FreedChild>()
  private closed = new Map<string, string | null>()
  private sections = new Map<string, Section>()
  private tabOrder: Record<string, string[]> = {}
  private pinnedTabs: Record<string, string[]> = {}
  private worktreeOrder: string[] = []
  private collapsed = true
  private sidebar = false
  private reviewDiffStyle: "unified" | "split" = "unified"
  private defaultBase: string | undefined
  private activeTarget: SidebarTarget | undefined
  private readonly log: (msg: string) => void
  private saving: Promise<void> | undefined
  private dirty = false
  private failed = false

  private readonly root: string
  private migrated = false
  private loadFailed = false

  constructor(root: string, log: (msg: string) => void) {
    this.root = root
    this.file = path.join(root, STATE_DIR, STATE_FILE)
    this.log = log
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  getWorktrees(): Worktree[] {
    return [...this.worktrees.values()]
  }

  getWorktree(id: string): Worktree | undefined {
    return this.worktrees.get(id)
  }

  /**
   * Find worktree by its filesystem path.
   *
   * Compares with `pathKey`, so a symlinked parent (`/tmp` -> `/private/tmp` on macOS) or a case
   * variant still finds the row. A lexical compare misses both, and every caller uses the answer to
   * decide which worktree a session, a terminal, or a tool call belongs to.
   */
  findWorktreeByPath(wtPath: string): Worktree | undefined {
    const target = pathKey(wtPath)
    for (const wt of this.worktrees.values()) {
      if (pathKey(wt.path) === target) return wt
    }
    return undefined
  }

  getSessions(worktreeId?: string): ManagedSession[] {
    const all = [...this.sessions.values()]
    if (worktreeId === undefined) return all
    return all.filter((s) => s.worktreeId === worktreeId)
  }

  getSession(id: string): ManagedSession | undefined {
    return this.sessions.get(id)
  }

  /** Children whose worktrees were freed, with their session IDs. */
  getFreed(): Array<FreedChild & { id: string }> {
    return [...this.freed].map(([id, child]) => ({ id, ...child }))
  }

  getFreedChild(id: string): FreedChild | undefined {
    return this.freed.get(id)
  }

  /** Stop listing a freed child under its parent. */
  forgetFreed(id: string): void {
    if (this.freed.delete(id)) void this.save()
  }

  private pruneFreed(parents: ReadonlySet<string>): void {
    for (const [id, child] of this.freed) {
      if (!parents.has(child.parentSessionId)) continue
      // When the parent itself was released, keep its released children under the surviving coordinator.
      const parent = this.freed.get(child.parentSessionId)
      if (parent) child.parentSessionId = parent.parentSessionId
      else this.freed.delete(id)
    }
  }

  isSessionClosed(id: string): boolean {
    return this.closed.has(id)
  }

  /** Returns the worktree directory for a session, or undefined for local sessions. */
  directoryFor(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId)
    if (!session?.worktreeId) return undefined
    return this.worktrees.get(session.worktreeId)?.path
  }

  /** Returns all session IDs that belong to any worktree. */
  worktreeSessionIds(): Set<string> {
    const ids = new Set<string>()
    for (const s of this.sessions.values()) {
      if (s.worktreeId) ids.add(s.id)
    }
    return ids
  }

  // ---------------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------------

  addWorktree(params: {
    branch: string
    path: string
    parentBranch: string
    remote?: string
    groupId?: string
    label?: string
    branchOwned?: boolean
  }): Worktree {
    const id = generateId("wt")
    const wt: Worktree = {
      id,
      branch: params.branch,
      path: params.path,
      parentBranch: params.parentBranch,
      createdAt: new Date().toISOString(),
    }
    if (params.remote) wt.remote = params.remote
    if (params.groupId) {
      wt.groupId = params.groupId
      // Earlier siblings may already have been moved while this checkout was in progress.
      const sibling = this.getWorktrees().find((item) => item.groupId === params.groupId)
      if (sibling?.pinned) wt.pinned = true
      if (sibling?.sectionId) wt.sectionId = sibling.sectionId
    }
    if (params.label) wt.label = params.label
    if (params.branchOwned !== undefined) wt.branchOwned = params.branchOwned
    this.worktrees.set(id, wt)
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    this.log(
      `Added worktree ${id}: ${params.branch}${params.label ? ` (label=${params.label})` : ""}${params.groupId ? ` (group=${params.groupId})` : ""}`,
    )
    void this.save()
    return wt
  }

  restoreWorktree(params: {
    branch: string
    path: string
    parentBranch: string
    remote?: string
    createdAt: string
  }): Worktree {
    const existing = this.findWorktreeByPath(params.path)
    if (existing) return existing
    const id = generateId("wt")
    const wt: Worktree = {
      id,
      branch: params.branch,
      path: params.path,
      parentBranch: params.parentBranch,
      createdAt: params.createdAt,
    }
    if (params.remote) wt.remote = params.remote
    this.worktrees.set(id, wt)
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    this.log(`Restored worktree ${id}: ${params.branch} (${params.path})`)
    void this.save()
    return wt
  }

  updateWorktreeBranch(id: string, branch: string): boolean {
    const wt = this.worktrees.get(id)
    if (!wt || wt.branch === branch) return false
    if (!wt.originalBranch && wt.branchOwned !== false) wt.originalBranch = wt.branch
    this.log(`Updated worktree ${id} branch: ${wt.branch} → ${branch}`)
    return this.changeBranch(wt, branch)
  }

  armAutoName(id: string, sessionId: string): void {
    const wt = this.worktrees.get(id)
    if (!wt || wt.branchOwned !== true) return
    wt.autoNameSessionId = sessionId
    wt.autoNamePromptCount = 0
    void this.save()
  }

  clearAutoName(id: string): void {
    const wt = this.worktrees.get(id)
    if (!wt?.autoNameSessionId) return
    wt.autoNameSessionId = undefined
    wt.autoNamePromptCount = undefined
    void this.save()
  }

  /** Increment the prompt counter for an armed worktree and return the new
   *  count, or undefined when the worktree is no longer armed. */
  incrementAutoNameCount(id: string): number | undefined {
    const wt = this.worktrees.get(id)
    if (!wt?.autoNameSessionId) return undefined
    wt.autoNamePromptCount = (wt.autoNamePromptCount ?? 0) + 1
    void this.save()
    return wt.autoNamePromptCount
  }

  renameOwnedBranch(id: string, current: string, branch: string): boolean {
    const wt = this.worktrees.get(id)
    if (!wt || wt.branch !== current || wt.branchOwned !== true) return false
    wt.originalBranch = undefined
    this.log(`Automatically renamed worktree ${id} branch: ${current} → ${branch}`)
    return this.changeBranch(wt, branch)
  }

  private changeBranch(wt: Worktree, branch: string): boolean {
    wt.branch = branch
    wt.prNumber = wt.prUrl = wt.prState = undefined
    wt.autoNameSessionId = wt.autoNamePromptCount = undefined
    void this.save()
    return true
  }

  updateWorktreeLabel(id: string, label: string): void {
    const wt = this.worktrees.get(id)
    if (!wt) return
    wt.label = label || undefined
    this.log(`Updated worktree ${id} label to "${label}"`)
    void this.save()
  }

  setDiffBase(id: string, branch?: string): void {
    const wt = this.worktrees.get(id)
    if (!wt || wt.diffBase === branch) return
    wt.diffBase = branch
    void this.save()
  }

  /** Record that Agent Manager created the worktree for this child session. */
  ownWorktree(id: string, sessionId: string): void {
    const wt = this.worktrees.get(id)
    if (!wt || wt.ownerSessionId === sessionId) return
    wt.ownerSessionId = sessionId
    void this.save()
  }

  /** Pin or unpin a worktree. Multi-version siblings follow so the group stays together. */
  setWorktreePinned(id: string, pinned: boolean): void {
    const wt = this.worktrees.get(id)
    if (!wt) return
    for (const item of this.worktrees.values()) {
      if (item.id !== id && (!wt.groupId || item.groupId !== wt.groupId)) continue
      item.pinned = pinned || undefined
    }
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    void this.save()
  }

  updateWorktreePR(id: string, prNumber?: number, prUrl?: string, prState?: string): void {
    const wt = this.worktrees.get(id)
    if (!wt) return
    if (wt.prNumber === prNumber && wt.prUrl === prUrl && wt.prState === prState) return
    wt.prNumber = prNumber
    wt.prUrl = prUrl
    wt.prState = prState
    void this.save()
  }

  freeWorktree(id: string): void {
    const wt = this.worktrees.get(id)
    if (!wt) return
    const freedAt = new Date().toISOString()
    for (const s of this.getSessions(id)) {
      if (!s.parentSessionId || (wt.ownerSessionId && wt.ownerSessionId !== s.id)) continue
      this.freed.set(s.id, {
        parentSessionId: s.parentSessionId,
        createdAt: s.createdAt,
        freedAt,
        branch: wt.branch,
        label: wt.label,
        prNumber: wt.prNumber,
        prUrl: wt.prUrl,
        prState: wt.prState,
      })
    }
    this.removeWorktree(id)
  }

  removeWorktree(id: string): ManagedSession[] {
    const removed = this.worktrees.delete(id)
    if (!removed) return []

    const orphaned: ManagedSession[] = []
    for (const s of this.sessions.values()) {
      if (s.worktreeId === id) {
        orphaned.push({ ...s })
        this.sessions.delete(s.id)
      }
    }

    for (const [session, worktree] of this.closed) {
      if (worktree === id) this.closed.delete(session)
    }
    if (orphaned.length > 0) this.pruneFreed(new Set(orphaned.map((s) => s.id)))

    delete this.tabOrder[id]
    delete this.pinnedTabs[id]
    this.setNormalizedWorktreeOrder(this.worktreeOrder.filter((item) => item !== id))

    this.log(`Removed worktree ${id}, removed ${orphaned.length} sessions`)
    void this.save()
    return orphaned
  }

  addSession(sessionId: string, worktreeId: string | null, parentSessionId?: string): ManagedSession {
    this.closed.delete(sessionId)
    // A freed child filed again, such as by Reopen, is its parent's child again.
    const parent = parentSessionId ?? this.freed.get(sessionId)?.parentSessionId
    this.freed.delete(sessionId)
    const created = new Date().toISOString()
    const session: ManagedSession = { id: sessionId, worktreeId, createdAt: created, parentSessionId: parent }
    this.sessions.set(sessionId, session)
    const worktree = worktreeId ? this.worktrees.get(worktreeId) : undefined
    if (worktree?.autoNameSessionId && worktreeId && this.getSessions(worktreeId).length > 1) {
      worktree.autoNameSessionId = undefined
      worktree.autoNamePromptCount = undefined
    }
    this.log(`Added session ${sessionId} to worktree ${worktreeId ?? "local"}`)
    void this.save()
    return session
  }

  /** Move an existing session to a worktree (or back to local when null). */
  moveSession(sessionId: string, worktreeId: string | null): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    const previous = session.worktreeId ? this.worktrees.get(session.worktreeId) : undefined
    if (previous?.autoNameSessionId === sessionId) {
      previous.autoNameSessionId = undefined
      previous.autoNamePromptCount = undefined
    }
    // The tabs of the previous worktree must not keep the session: a worktree shows the sessions in its tab order.
    if (session.worktreeId && session.worktreeId !== worktreeId) this.dropTab(session.worktreeId, sessionId)
    session.worktreeId = worktreeId
    const worktree = worktreeId ? this.worktrees.get(worktreeId) : undefined
    if (worktree?.autoNameSessionId) {
      worktree.autoNameSessionId = undefined
      worktree.autoNamePromptCount = undefined
    }
    this.log(`Moved session ${sessionId} to ${worktreeId ?? "local"}`)
    void this.save()
  }

  private dropTab(key: string, id: string): void {
    const order = this.tabOrder[key]?.filter((item) => item !== id)
    if (order?.length) this.tabOrder[key] = order
    else delete this.tabOrder[key]
    const pinned = this.pinnedTabs[key]?.filter((item) => item !== id)
    if (pinned?.length) this.pinnedTabs[key] = pinned
    else delete this.pinnedTabs[key]
  }

  closeSession(id: string, worktreeId: string | null): void {
    this.closed.delete(id)
    this.closed.set(id, worktreeId)
    if (this.closed.size > CLOSED_LIMIT) this.closed.delete(this.closed.keys().next().value!)
    const target = this.activeTarget
    if (target?.kind === "session" && target.sessionId === id) {
      this.activeTarget = worktreeId
        ? { projectId: target.projectId, kind: "worktree", worktreeId }
        : { projectId: target.projectId, kind: "local" }
    }
    this.removeSession(id)
  }

  removeSession(id: string): void {
    this.sessions.delete(id)
    this.pruneFreed(new Set([id]))

    // Remove this session from any tab order arrays
    for (const [key, order] of Object.entries(this.tabOrder)) {
      const idx = order.indexOf(id)
      if (idx !== -1) {
        order.splice(idx, 1)
        if (order.length === 0) delete this.tabOrder[key]
      }
    }

    for (const [key, pinned] of Object.entries(this.pinnedTabs)) {
      const idx = pinned.indexOf(id)
      if (idx !== -1) {
        pinned.splice(idx, 1)
        if (pinned.length === 0) delete this.pinnedTabs[key]
      }
    }

    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Tab order
  // ---------------------------------------------------------------------------

  getTabOrder(): Record<string, string[]> {
    return this.tabOrder
  }

  setTabOrder(key: string, order: string[]): void {
    this.tabOrder[key] = order
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Pinned tabs
  // ---------------------------------------------------------------------------

  getPinnedTabs(): Record<string, string[]> {
    return this.pinnedTabs
  }

  /** Pinned session ids for one context, in pin order. An empty list clears the key. */
  setPinnedTabs(key: string, ids: string[]): void {
    if (ids.length === 0) {
      delete this.pinnedTabs[key]
      void this.save()
      return
    }
    this.pinnedTabs[key] = ids
    void this.save()
  }

  /** Last selected sidebar target (Local/worktree/session) for seamless restore. */
  getActiveTarget(): SidebarTarget | undefined {
    return this.activeTarget
  }

  setActiveTarget(target: SidebarTarget | undefined): void {
    const cur = this.activeTarget
    const same =
      cur?.kind === target?.kind &&
      cur?.projectId === target?.projectId &&
      (cur?.kind !== "worktree" || target?.kind !== "worktree" || cur.worktreeId === target.worktreeId) &&
      (cur?.kind !== "session" || target?.kind !== "session" || cur.sessionId === target.sessionId)
    if (same) return
    this.activeTarget = target
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Worktree order
  // ---------------------------------------------------------------------------

  getWorktreeOrder(): string[] {
    return this.worktreeOrder
  }

  setWorktreeOrder(order: string[]): void {
    this.setNormalizedWorktreeOrder(order)
    void this.save()
  }

  /** Top-level worktrees: ungrouped and pinned. Pinned worktrees render above sections. */
  private top(id: string): boolean {
    const wt = this.worktrees.get(id)
    return !!wt && (!wt.sectionId || wt.pinned === true)
  }

  private ordered(order: string[]): string[] {
    const idx = new Map(order.map((id, i) => [id, i] as const))
    return [...this.worktrees.values()]
      .filter((wt) => this.top(wt.id))
      .sort((a, b) => (idx.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (idx.get(b.id) ?? Number.MAX_SAFE_INTEGER))
      .map((wt) => wt.id)
  }

  private setNormalizedWorktreeOrder(order: string[]): boolean {
    const valid = new Set<string>()
    for (const sec of this.sections.values()) valid.add(sec.id)
    for (const wt of this.worktrees.values()) valid.add(wt.id)

    const result: string[] = []
    const seen = new Set<string>()
    const add = (id: string) => {
      if (!valid.has(id) || seen.has(id)) return
      result.push(id)
      seen.add(id)
    }

    for (const id of order) add(id)
    for (const sec of [...this.sections.values()].sort((a, b) => a.order - b.order)) add(sec.id)
    for (const wt of this.worktrees.values()) add(wt.id)

    const normalized = [
      ...this.ordered(result),
      ...result.filter((id) => this.sections.has(id)),
      ...result.filter((id) => this.worktrees.has(id) && !this.top(id)),
    ]

    const changed =
      normalized.length !== this.worktreeOrder.length || normalized.some((id, idx) => id !== this.worktreeOrder[idx])
    this.worktreeOrder = normalized
    return this.syncSectionOrder() || changed
  }

  private syncSectionOrder(): boolean {
    const top = this.worktreeOrder.filter((id) => {
      if (this.sections.has(id)) return true
      return false
    })
    const index = new Map(top.map((id, idx) => [id, idx] as const))
    const changes = [...this.sections.values()].map((sec) => {
      const order = index.get(sec.id)
      if (order === undefined || sec.order === order) return false
      sec.order = order
      return true
    })
    return changes.some(Boolean)
  }

  // ---------------------------------------------------------------------------
  // Sections
  // ---------------------------------------------------------------------------

  getSections(): Section[] {
    return [...this.sections.values()].sort((a, b) => a.order - b.order)
  }

  getSection(id: string): Section | undefined {
    return this.sections.get(id)
  }

  /** Return IDs of worktrees assigned to the given section. */
  getWorktreesInSection(id: string): string[] {
    const result: string[] = []
    for (const wt of this.worktrees.values()) {
      if (wt.sectionId === id) result.push(wt.id)
    }
    return result
  }

  addSection(name: string, color: string | null, worktreeIds?: string[]): Section {
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    const id = generateId("sec")
    const order = this.worktreeOrder.filter((item) => {
      if (this.sections.has(item)) return true
      const wt = this.worktrees.get(item)
      return !!wt && !wt.sectionId
    }).length
    const sec: Section = { id, name, color, order, collapsed: false }
    this.sections.set(id, sec)
    this.worktreeOrder.push(id)
    if (worktreeIds) this.assignSection(worktreeIds, id)
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    this.log(`Added section ${id}: "${name}"`)
    void this.save()
    return sec
  }

  renameSection(id: string, name: string): void {
    const sec = this.sections.get(id)
    if (!sec || !name) return
    sec.name = name
    this.log(`Renamed section ${id} to "${name}"`)
    void this.save()
  }

  setSectionColor(id: string, color: string | null): void {
    const sec = this.sections.get(id)
    if (!sec) return
    sec.color = color
    void this.save()
  }

  toggleSection(id: string): void {
    const sec = this.sections.get(id)
    if (!sec) return
    sec.collapsed = !sec.collapsed
    void this.save()
  }

  deleteSection(id: string): void {
    if (!this.sections.delete(id)) return
    // Ungroup all worktrees in this section — do NOT delete them
    for (const wt of this.worktrees.values()) {
      if (wt.sectionId === id) wt.sectionId = undefined
    }
    this.setNormalizedWorktreeOrder(this.worktreeOrder.filter((item) => item !== id))
    this.log(`Deleted section ${id}, ungrouped its worktrees`)
    void this.save()
  }

  moveSection(id: string, dir: -1 | 1): void {
    const repaired = this.setNormalizedWorktreeOrder(this.worktreeOrder)
    const top = this.worktreeOrder.filter((item) => {
      if (this.sections.has(item)) return true
      const wt = this.worktrees.get(item)
      return !!wt && !wt.sectionId
    })
    const idx = top.indexOf(id)
    const next = idx + dir
    if (idx === -1 || next < 0 || next >= top.length) {
      if (repaired) void this.save()
      return
    }
    const target = top[next]!
    const result = [...this.worktreeOrder]
    const fi = result.indexOf(id)
    if (fi === -1 || result.indexOf(target) === -1) {
      if (repaired) void this.save()
      return
    }
    result.splice(fi, 1)
    const insertAt = result.indexOf(target) + (dir === 1 ? 1 : 0)
    result.splice(insertAt, 0, id)
    this.setNormalizedWorktreeOrder(result)
    void this.save()
  }

  moveToSection(worktreeIds: string[], sectionId: string | null): void {
    this.assignSection(worktreeIds, sectionId ?? undefined)
    this.setNormalizedWorktreeOrder(this.worktreeOrder)
    void this.save()
  }

  private assignSection(ids: string[], sectionId: string | undefined) {
    const groups = new Set(ids.map((id) => this.worktrees.get(id)?.groupId))
    const selected = new Set(ids)
    for (const wt of this.worktrees.values()) {
      if (selected.has(wt.id) || (wt.groupId && groups.has(wt.groupId))) wt.sectionId = sectionId
    }
  }

  // ---------------------------------------------------------------------------
  // Sessions collapsed
  // ---------------------------------------------------------------------------

  getSessionsCollapsed(): boolean {
    return this.collapsed
  }

  setSessionsCollapsed(value: boolean): void {
    this.collapsed = value
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Sidebar collapsed
  // ---------------------------------------------------------------------------

  getSidebarCollapsed(): boolean {
    return this.sidebar
  }

  setSidebarCollapsed(value: boolean): void {
    this.sidebar = value
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Review diff style
  // ---------------------------------------------------------------------------

  getReviewDiffStyle(): "unified" | "split" {
    return this.reviewDiffStyle
  }

  setReviewDiffStyle(value: "unified" | "split"): void {
    this.reviewDiffStyle = value
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Default base branch
  // ---------------------------------------------------------------------------

  getDefaultBaseBranch(): string | undefined {
    return this.defaultBase
  }

  setDefaultBaseBranch(value: string | undefined): void {
    this.defaultBase = value
    void this.save()
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  async load(): Promise<StateLoadResult> {
    // Migrate Agent Manager data from .kilocode → .kilo before first read
    let migration: MigrationResult = { refsFixed: 0 }
    if (!this.migrated) {
      this.migrated = true
      migration = await migrateAgentManagerData(this.root, this.log)
    }
    try {
      const content = await fs.promises.readFile(this.file, "utf-8")
      this.apply(content)
      this.loadFailed = false
      return { ...migration, status: "loaded" }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") {
        this.loadFailed = false
        if (await this.importLegacyState()) return { ...migration, status: "loaded" }
        return { ...migration, status: "missing" }
      }
      if (code !== "ENOENT") {
        this.log(`Failed to load state: ${error}`)
        this.loadFailed = true
      }
    }
    return { ...migration, status: "failed" }
  }

  /**
   * First run on the v2 state location: the v1 file stays untouched, its content is read once and
   * written to the v2 file.
   */
  private async importLegacyState(): Promise<boolean> {
    const legacy = path.join(this.root, KILO_DIR, STATE_FILE)
    try {
      const content = await fs.promises.readFile(legacy, "utf-8")
      this.apply(content)
      this.log(`Imported Agent Manager state from ${legacy}`)
      await this.save()
      return true
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT") this.log(`Failed to import legacy Agent Manager state: ${error}`)
      return false
    }
  }

  /**
   * Adds the v1 sessions created since `since` that this state does not have yet, with their worktrees, after
   * `kilo2 import v1` brought those sessions into the v2 store. A v1 worktree whose directory is gone is skipped
   * with its sessions, and so is a session `exists` does not find in the store: earlier v2 builds wrote their own
   * sessions to the v1 file. Returns the number of sessions added.
   */
  async importLegacySessions(since: number, exists: (id: string) => Promise<boolean>): Promise<number> {
    const content = await fs.promises
      .readFile(path.join(this.root, KILO_DIR, STATE_FILE), "utf-8")
      .catch(() => undefined)
    if (!content) return 0
    const data = JSON.parse(content) as StateFile
    const candidates = Object.entries(data.sessions ?? {})
      .filter(
        ([id, session]) => !this.sessions.has(id) && !this.closed.has(id) && Date.parse(session.createdAt) >= since,
      )
      .map(([id, session]) => ({
        id,
        session,
        worktree: session.worktreeId ? data.worktrees?.[session.worktreeId] : undefined,
      }))
      .filter((entry) => !entry.session.worktreeId || (entry.worktree && fs.existsSync(entry.worktree.path)))
    const found = await Promise.all(candidates.map((entry) => exists(entry.id)))
    const added = candidates.filter((_, index) => found[index])
    for (const entry of added) {
      const target = entry.worktree ? this.restoreWorktree(entry.worktree) : undefined
      this.sessions.set(entry.id, { id: entry.id, worktreeId: target?.id ?? null, createdAt: entry.session.createdAt })
    }
    if (added.length > 0) {
      this.log(`Imported ${added.length} Kilo v1 sessions from ${KILO_DIR}/${STATE_FILE}`)
      await this.save()
    }
    return added.length
  }

  async prepareRecovery(): Promise<boolean> {
    if (!this.loadFailed) return true
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const backup = `${this.file}.corrupt-${stamp}`
    try {
      await fs.promises.rename(this.file, backup)
      this.loadFailed = false
      this.log(`Backed up unreadable state to ${backup}`)
      return true
    } catch (error) {
      this.log(`Failed to back up unreadable state: ${error}`)
      return false
    }
  }

  private apply(content: string): void {
    const data = JSON.parse(content) as StateFile
    this.worktrees.clear()
    this.sessions.clear()
    this.closed.clear()
    this.sections.clear()
    this.tabOrder = {}
    this.pinnedTabs = {}
    this.worktreeOrder = []
    this.reviewDiffStyle = "unified"

    this.loadWorktrees(data.worktrees)
    const pruned = this.loadSessions(data.sessions)
    // A freed child shows under its parent only, so it goes with the parent.
    const freed = Object.entries(data.freed ?? {}).filter(([, child]) => this.sessions.has(child?.parentSessionId))
    this.freed = new Map(freed)
    this.restoreClosed(data.closedSessions)
    for (const [id, sec] of Object.entries(data.sections ?? {})) {
      this.sections.set(id, { id, ...sec })
    }
    if (data.tabOrder) {
      this.tabOrder = data.tabOrder
    }
    if (data.pinnedTabs) {
      this.pinnedTabs = data.pinnedTabs
    }
    if (data.worktreeOrder) {
      this.worktreeOrder = data.worktreeOrder
    }
    const repaired = this.setNormalizedWorktreeOrder(this.worktreeOrder)
    // State files from before this preference was explicit used the expanded layout.
    this.collapsed = data.sessionsCollapsed ?? false
    this.sidebar = data.sidebarCollapsed ?? false
    if (data.reviewDiffStyle === "split") {
      this.reviewDiffStyle = "split"
    }
    this.defaultBase = data.defaultBaseBranch
    this.activeTarget = validTarget(data.activeTarget)
    this.log(`Loaded state: ${this.worktrees.size} worktrees, ${this.sessions.size} sessions`)
    if (pruned > 0 || repaired) {
      if (pruned > 0) this.log(`Pruned ${pruned} orphaned sessions`)
      void this.save()
    }
  }

  private loadWorktrees(worktrees: StateFile["worktrees"]): void {
    for (const [id, wt] of Object.entries(worktrees ?? {})) {
      // Rewrite stale .kilocode paths while preserving the separator style already stored.
      const fixed =
        wt.path?.replace(/([/\\])\.kilocode([/\\])/g, (_match, leadingSep, trailingSep) => {
          return `${leadingSep}.kilo${trailingSep}`
        }) ?? wt.path
      this.worktrees.set(id, { id, ...wt, path: fixed })
    }
  }

  private loadSessions(sessions: StateFile["sessions"]): number {
    let pruned = 0
    for (const [id, s] of Object.entries(sessions ?? {})) {
      const ref = s.worktreeId
      const parent = s.parentSessionId
      const session: ManagedSession = { id, worktreeId: ref, createdAt: s.createdAt, parentSessionId: parent }
      // Skip orphaned sessions referencing a deleted worktree; local sessions have none.
      if (ref !== null && (!ref || !this.worktrees.has(ref))) {
        pruned++
        continue
      }
      this.sessions.set(id, session)
    }
    return pruned
  }

  private restoreClosed(value: StateFile["closedSessions"]): void {
    if (!value || typeof value !== "object" || Array.isArray(value)) return
    for (const [id, ref] of Object.entries(value)) {
      if (ref === null || (typeof ref === "string" && this.worktrees.has(ref))) this.closed.set(id, ref)
    }
  }

  /*
   * `validate(root)` used to live here: it removed every worktree row whose directory was missing
   * and deleted the session mappings with it. That silently discarded conversation history for
   * worktrees a user could still restore from their branch, and it never ran — nothing in src/
   * called it. Worktree health now lives in worktree-reconcile.ts, which classifies rows instead of
   * deleting them and only drops a row when the directory, the branch, and the sessions are all
   * gone.
   */

  /** Wait for any in-flight save to complete without triggering a new one. */
  async flush(): Promise<void> {
    const active = this.saving
    if (active) await active
    if (this.dirty) await this.save()
  }

  async save(): Promise<void> {
    if (this.loadFailed) {
      this.log("Skipping save because state failed to load")
      return
    }

    this.dirty = true
    this.failed = false
    while (this.dirty && !this.failed) {
      await (this.saving ?? this.startSave())
    }
  }

  private startSave(): Promise<void> {
    const run = this.drain().finally(() => {
      if (this.saving === run) this.saving = undefined
    })
    this.saving = run
    return run
  }

  private async drain(): Promise<void> {
    while (this.dirty) {
      this.dirty = false
      try {
        await this.writeToDisk()
      } catch (error) {
        this.dirty = true
        this.failed = true
        this.log(`Failed to save state: ${error}`)
        return
      }
    }
  }

  private async writeToDisk(): Promise<void> {
    const data: StateFile = { version: STATE_VERSION, worktrees: {}, sessions: {} }
    for (const [id, wt] of this.worktrees) {
      const { id: _, ...rest } = wt
      data.worktrees[id] = rest
    }
    for (const [id, s] of this.sessions) {
      const { id: _, ...rest } = s
      data.sessions[id] = rest
    }
    if (this.freed.size > 0) data.freed = Object.fromEntries(this.freed)
    if (this.closed.size > 0) data.closedSessions = Object.fromEntries(this.closed)
    if (this.sections.size > 0) {
      data.sections = {}
      for (const [id, sec] of this.sections) {
        const { id: _, ...rest } = sec
        data.sections[id] = rest
      }
    }
    if (Object.keys(this.tabOrder).length > 0) {
      data.tabOrder = this.tabOrder
    }
    if (Object.keys(this.pinnedTabs).length > 0) {
      data.pinnedTabs = this.pinnedTabs
    }
    if (this.worktreeOrder.length > 0) {
      data.worktreeOrder = this.worktreeOrder
    }
    data.sessionsCollapsed = this.collapsed
    if (this.sidebar) {
      data.sidebarCollapsed = true
    }
    if (this.reviewDiffStyle === "split") {
      data.reviewDiffStyle = "split"
    }
    if (this.defaultBase) {
      data.defaultBaseBranch = this.defaultBase
    }
    if (this.activeTarget) {
      data.activeTarget = this.activeTarget
    }

    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
    try {
      const dir = path.dirname(this.file)
      if (!fs.existsSync(dir)) await fs.promises.mkdir(dir, { recursive: true })
      const content = JSON.stringify(data, null, 2)
      await fs.promises.writeFile(tmp, content, "utf-8")
      await fs.promises.rename(tmp, this.file)
    } catch (error) {
      await fs.promises.rm(tmp, { force: true }).catch((err) => this.log(`Failed to remove temp state file: ${err}`))
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT") {
        this.log("State directory was removed, skipping save")
        return
      }
      throw error
    }
  }
}

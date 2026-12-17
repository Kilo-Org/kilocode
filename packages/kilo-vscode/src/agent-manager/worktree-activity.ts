import { existsSync } from "fs"
import { runningFromEvent } from "../session-status"
import { foldPath } from "./project/paths"
import type { AgentManagerConnection } from "./connection"
import { parseSessionRequestEvent, record, string, type SessionRequestEvent } from "./session-activity-events"

type Snapshot = {
  /** The sessions of the directory, so events without a location can find it. */
  sessions?: string[]
  statuses: Record<string, { type: string }>
  permissions: Array<{ id: string; sessionID: string }>
  questions: Array<{ id: string; sessionID: string }>
}

type Change =
  | { kind: "session"; sessionID: string }
  | { kind: "status"; sessionID: string; type: string }
  | { kind: "permission.add"; id: string; sessionID: string }
  | { kind: "permission.remove"; id: string; sessionID: string }
  | { kind: "question.add"; id: string; sessionID: string }
  | { kind: "question.remove"; id: string; sessionID: string }
  | { kind: "clear"; sessionID: string; deleted: boolean }

type State = {
  dir: string
  loaded: boolean
  sessions: Set<string>
  statuses: Map<string, string>
  permissions: Map<string, string>
  questions: Map<string, string>
  request?: Request
}

type Request = {
  readonly state: State
  readonly events: Change[]
  readonly promise: Promise<void>
}

type Refresh = { active?: ReturnType<ActivityClient["session"]["active"]> }

type Options = {
  paths: () => string[]
  load: (dir: string, refresh: Refresh) => Promise<Snapshot>
  post: (active: string[]) => void
  log: (err: unknown) => void
}

type FactoryOptions = {
  connection: Pick<AgentManagerConnection, "client" | "state" | "onState" | "onEvent">
  paths: () => string[]
  post: (active: string[]) => void
  status: (sessionID: string, running: boolean) => void
  log: (err: unknown) => void
}

type ActivityClient = Awaited<ReturnType<FactoryOptions["connection"]["client"]>>

const TYPES = new Set([
  "session.created",
  "session.status",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.retry.scheduled",
  "session.idle",
  "session.deleted",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "global.disposed",
])

function directoryKey(dir: string): string {
  const value = foldPath(dir.replace(/\\/g, "/"))
  if (/^[A-Za-z]:\/+$/u.test(value)) return `${value.slice(0, 2)}/`
  const result = value.replace(/\/+$/u, "")
  return result || "/"
}

function requestChange(event: SessionRequestEvent): Change {
  const action = event.add ? "add" : "remove"
  return { kind: `${event.kind}.${action}`, id: event.id, sessionID: event.sessionID }
}

export class WorktreeActivity {
  private states = new Map<string, State>()
  private cache?: string[]
  private dead = false

  constructor(private readonly opts: Options) {}

  static accepts(event: unknown): boolean {
    const value = record(event)
    return value !== undefined && typeof value.type === "string" && TYPES.has(value.type)
  }

  async sync(force = false): Promise<void> {
    if (this.dead) return

    const wanted = new Map<string, State>()
    for (const dir of this.opts.paths()) {
      if (typeof dir !== "string" || !dir) continue
      const key = directoryKey(dir)
      if (wanted.has(key)) continue
      const state = this.states.get(key) ?? this.state(dir)
      state.dir = dir
      wanted.set(key, state)
    }
    for (const [key, state] of this.states) {
      if (!wanted.has(key)) this.invalidate(state)
    }
    this.states = wanted

    const refresh: Refresh = {}
    const jobs: Promise<void>[] = []
    for (const state of wanted.values()) {
      const req = state.request ?? (!state.loaded || force ? this.request(state, refresh) : undefined)
      if (req) jobs.push(req.promise)
    }
    await Promise.all(jobs)
    this.publish()
  }

  replay(): void {
    if (this.dead) return
    this.opts.post(this.cache?.slice() ?? [])
  }

  event(event: unknown, directory?: string): void {
    if (this.dead || !WorktreeActivity.accepts(event)) return
    const value = record(event)
    if (!value) return

    const type = value.type
    if (type === "global.disposed") {
      const dir = string(value.location && record(value.location)?.directory) ?? directory
      if (!dir) return
      const state = this.states.get(directoryKey(dir))
      if (!state) return
      this.invalidate(state)
      state.loaded = false
      this.publish()
      return
    }
    const change = this.change(type, value.data)
    if (!change) return
    // The server sends session events without a location: find the directory from the session it names.
    const dir =
      directory ?? (type === "session.created" ? string(record(record(value.data)?.location)?.directory) : undefined)
    const state = dir ? this.states.get(directoryKey(dir)) : this.bySession(change.sessionID)
    if (!state) return
    if (state.request) state.request.events.push(change)
    this.apply(state, change)
    this.publish()
  }

  pause(): void {
    if (this.dead) return
    for (const state of this.states.values()) {
      state.request = undefined
      state.loaded = false
    }
  }

  clear(): void {
    if (this.dead) return
    for (const state of this.states.values()) this.invalidate(state)
    this.states.clear()
    this.cache = []
    this.opts.post([])
  }

  dispose(): void {
    if (this.dead) return
    this.dead = true
    for (const state of this.states.values()) this.invalidate(state)
    this.states.clear()
    this.cache = []
  }

  private state(dir: string): State {
    return {
      dir,
      loaded: false,
      sessions: new Set(),
      statuses: new Map(),
      permissions: new Map(),
      questions: new Map(),
    }
  }

  private bySession(id: string) {
    for (const state of this.states.values()) {
      if (state.sessions.has(id) || state.statuses.has(id)) return state
    }
  }

  private request(state: State, refresh: Refresh): Request {
    const req: Request = {
      state,
      events: [],
      promise: Promise.resolve()
        .then(() => this.opts.load(state.dir, refresh))
        .then((snapshot) => this.finish(req, snapshot))
        .catch((err: unknown) => {
          if (this.valid(req)) req.state.loaded = false
          this.opts.log(err)
        })
        .finally(() => {
          if (state.request === req) state.request = undefined
        }),
    }
    state.request = req
    return req
  }

  private finish(req: Request, snapshot: Snapshot): void {
    if (!this.valid(req)) return
    const next = this.state(req.state.dir)
    for (const sessionID of snapshot.sessions ?? []) next.sessions.add(sessionID)
    for (const [sessionID, status] of Object.entries(snapshot.statuses ?? {})) {
      if (typeof status?.type === "string") next.statuses.set(sessionID, status.type)
    }
    for (const item of snapshot.permissions ?? []) {
      if (typeof item?.id === "string" && typeof item.sessionID === "string")
        next.permissions.set(item.id, item.sessionID)
    }
    for (const item of snapshot.questions ?? []) {
      if (typeof item?.id === "string" && typeof item.sessionID === "string")
        next.questions.set(item.id, item.sessionID)
    }
    for (const change of req.events) this.apply(next, change)
    Object.assign(req.state, {
      sessions: next.sessions,
      statuses: next.statuses,
      permissions: next.permissions,
      questions: next.questions,
      loaded: true,
    })
    this.publish()
  }

  private valid(req: Request): boolean {
    return !this.dead && req.state.request === req && this.states.get(directoryKey(req.state.dir)) === req.state
  }

  private invalidate(state: State): void {
    state.request = undefined
    state.loaded = false
    state.sessions.clear()
    state.statuses.clear()
    state.permissions.clear()
    state.questions.clear()
  }

  private change(type: unknown, props: unknown): Change | undefined {
    const value = record(props)
    if (!value) return undefined
    if (type === "session.created") {
      const sessionID = string(value.sessionID)
      return sessionID ? { kind: "session", sessionID } : undefined
    }
    if (type === "session.status") return this.status(value)
    if (type === "session.execution.started" || type === "session.retry.scheduled") return this.running(value, type)
    if (
      type === "session.execution.succeeded" ||
      type === "session.execution.failed" ||
      type === "session.execution.interrupted" ||
      type === "session.idle"
    )
      return type === "session.execution.failed" ? this.cleared(value, false) : this.idle(value)
    if (type === "session.deleted") return this.cleared(value, true)
    const request = parseSessionRequestEvent(type, value)
    return request ? requestChange(request) : undefined
  }

  private status(value: Record<string, unknown>): Change | undefined {
    const sessionID = string(value.sessionID)
    const status = record(value.status)
    const type = string(status?.type)
    return sessionID && type ? { kind: "status", sessionID, type } : undefined
  }

  private running(value: Record<string, unknown>, type: "session.execution.started" | "session.retry.scheduled"): Change | undefined {
    const sessionID = string(value.sessionID)
    if (!sessionID) return undefined
    return { kind: "status", sessionID, type: type === "session.retry.scheduled" ? "retry" : "busy" }
  }

  private idle(value: Record<string, unknown>): Change | undefined {
    const sessionID = string(value.sessionID)
    return sessionID ? { kind: "status", sessionID, type: "idle" } : undefined
  }

  private cleared(value: Record<string, unknown>, deleted: boolean): Change | undefined {
    const sessionID = string(value.sessionID) ?? string(record(value.info)?.id)
    return sessionID ? { kind: "clear", sessionID, deleted } : undefined
  }

  private apply(state: State, change: Change): void {
    // A failed run keeps its session, so the next run of that session still finds this directory.
    if (change.kind !== "clear" || !change.deleted) state.sessions.add(change.sessionID)
    if (change.kind === "session") return
    if (change.kind === "status") {
      state.statuses.set(change.sessionID, change.type)
      return
    }
    if (change.kind === "permission.add") {
      state.permissions.set(change.id, change.sessionID)
      return
    }
    if (change.kind === "permission.remove") {
      if (state.permissions.get(change.id) === change.sessionID) state.permissions.delete(change.id)
      return
    }
    if (change.kind === "question.add") {
      state.questions.set(change.id, change.sessionID)
      return
    }
    if (change.kind === "question.remove") {
      if (state.questions.get(change.id) === change.sessionID) state.questions.delete(change.id)
      return
    }
    if (change.deleted) state.sessions.delete(change.sessionID)
    state.statuses.delete(change.sessionID)
    for (const [id, sessionID] of state.permissions) {
      if (sessionID === change.sessionID) state.permissions.delete(id)
    }
    for (const [id, sessionID] of state.questions) {
      if (sessionID === change.sessionID) state.questions.delete(id)
    }
  }

  private active(state: State): boolean {
    if (!state.statuses.size) return false
    const blocked = new Set([...state.permissions.values(), ...state.questions.values()])
    for (const [sessionID, type] of state.statuses) {
      if ((type === "busy" || type === "retry") && !blocked.has(sessionID)) return true
    }
    return false
  }

  private publish(): void {
    if (this.dead) return
    const active: string[] = []
    for (const state of this.states.values()) {
      if (this.active(state)) active.push(state.dir)
    }
    // A reconnect can load many identical snapshots. Explicit replay still reaches a new webview.
    const prior = this.cache
    if (prior && prior.length === active.length && active.every((dir, index) => prior[index] === dir)) return
    this.cache = active.slice()
    this.opts.post(active)
  }
}

export function createWorktreeActivity(opts: FactoryOptions) {
  const activity = new WorktreeActivity({
    // The server has no Location for a worktree folder deleted on disk, so its load would fail and be retried on
    // every state push. Its sessions cannot run either; the folder loads again once it is restored.
    paths: () => opts.paths().filter((dir) => existsSync(dir)),
    load: async (dir, refresh) => {
      const client = await opts.connection.client()
      // The active set is server-wide. Share it within this refresh, never across reconnects.
      refresh.active ??= client.session.active()
      const [sessions, active, permission, form] = await Promise.all([
        client.session.list({ directory: dir, parentID: null }),
        refresh.active,
        client.permission.request.list({ location: { directory: dir } }),
        client.form.list({ location: { directory: dir } }),
      ])
      const ids = new Set(sessions.data.map((session) => session.id))
      const statuses = Object.fromEntries(
        Object.keys(active)
          .filter((id) => ids.has(id))
          .map((id) => [id, { type: "busy" }]),
      )
      return {
        sessions: [...ids],
        statuses,
        permissions: permission.data.map((item) => ({ id: item.id, sessionID: item.sessionID })),
        questions: form.data.map((item) => ({ id: item.id, sessionID: item.sessionID })),
      }
    },
    post: opts.post,
    log: opts.log,
  })
  const unsubEvent = opts.connection.onEvent((event) => {
    activity.event(event, event.location?.directory)
    const status = runningFromEvent(event)
    if (status) opts.status(status.sessionID, status.running)
  })
  const sync = (force = false) => {
    if (force) activity.replay()
    // Without a connection the load would fail for every directory and leave stale badges.
    if (opts.connection.state() !== "connected") return Promise.resolve()
    return activity.sync(force)
  }
  const unsubState = opts.connection.onState((state) => {
    if (state === "connecting") return activity.pause()
    if (state !== "connected") return activity.clear()
    // A restart may have lost or changed the busy and blocked sessions, so reload every directory.
    void sync(true)
  })
  return {
    sync,
    pause: () => activity.pause(),
    clear: () => activity.clear(),
    dispose: () => {
      unsubEvent()
      unsubState()
      activity.dispose()
    },
  }
}

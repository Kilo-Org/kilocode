// The welcome card of the move to Kilo v2, run by the host on top of the migration watch (src/migration-watch.ts). The
// sidebar shows the card the host computes and posts the user's answers; the host makes the `kilocode.migration` calls
// (inspect, start, resume, report), so the server runs the move and the webview only shows it. Only one Kilo window
// asks the questions: VS Code takes the TUI's lease (packages/tui/src/kilocode/migration/welcome.tsx), so VS Code and
// terminal windows take turns, and the others follow the move.
import { ClientError, OpenCode, isServiceUnavailableError } from "@opencode/client"
import { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Flock } from "@opencode/util/flock"
import { local } from "./local"
import type { MigrationWatch } from "./migration-watch"
import type { Target } from "./relay"
import type {
  MigrationAction,
  MigrationAnswers,
  MigrationCard,
  MigrationError,
  MigrationLeft,
  MigrationSessionPick,
  MigrationSnapshot,
  MigrationStep,
  MigrationView,
} from "./shared/migration-state"

export type MigrationApi = {
  readonly inspect: (input: { readonly since?: string }) => Promise<KiloMigrationRpc.Inventory>
  readonly start: (choices: KiloMigrationRpc.Choices) => Promise<KiloMigrationRpc.Status>
  readonly resume: (input?: { readonly backup?: KiloMigrationRpc.BackupChoice }) => Promise<KiloMigrationRpc.Status>
  readonly report: () => Promise<KiloMigrationRpc.Report>
}

/** Takes the lease of the welcome questions; resolves with its release once this window holds it. */
export type MigrationLease = (input: { signal: AbortSignal; onWait: () => void }) => Promise<() => Promise<void>>

const DAY = 86_400_000
/** The TUI's lease key: one Kilo window at a time asks the welcome questions. */
const LEASE = "kilo-migration-welcome"

/** The calls through the server `server()` returns now: during the move it starts again on `kilo.db`. */
export function migrationApi(input: { server: () => Promise<Target>; directory: string }): MigrationApi {
  const rpc = async () => {
    const server = await input.server()
    return OpenCode.make({ baseUrl: server.url, headers: { authorization: server.authorization }, fetch: local }).rpc(
      KiloMigrationRpc.Definition,
    )
  }
  const options = { location: { directory: input.directory } }
  return {
    inspect: async (value) => (await rpc()).inspect(value, options),
    start: async (choices) => (await rpc()).start({ choices, client: "vscode" }, options),
    resume: async (value = {}) => (await rpc()).resume(value, options),
    report: async () => (await rpc()).report({}, options),
  }
}

/** The lease in `dir`, the `locks` folder of the Kilo state folder the TUI uses too. */
export function migrationLease(dir: string, options: { maxDelayMs?: number } = {}): MigrationLease {
  return (input) =>
    Flock.acquire(LEASE, {
      dir,
      staleMs: 600_000,
      signal: input.signal,
      onWait: input.onWait,
      // The questions can stay open for as long as the user likes; the other windows wait for them.
      timeoutMs: 7 * DAY,
      ...options,
    }).then((lease) => lease.release)
}

/** Runs the card for one window. `start` attaches the sidebar: until then the window takes no lease. */
export function createMigrationWelcome(input: {
  watch: MigrationWatch
  api: MigrationApi
  lease: MigrationLease
  log: (text: string) => void
  now?: () => number
  /** How long to wait before asking again after a failed inspect or report. */
  retry?: number
}) {
  const now = input.now ?? Date.now
  const retry = input.retry ?? 1_000
  const listeners = new Set<(view: MigrationView) => void>()
  const state = {
    card: undefined as MigrationCard | undefined,
    error: undefined as MigrationError | undefined,
    /** The state a `start` or `resume` acts from, until the status leaves it. */
    busy: undefined as KiloMigrationRpc.State | undefined,
    attached: false,
    open: false,
    disposed: false,
    reporting: false,
    last: "",
  }
  const lease = {
    release: undefined as (() => Promise<void>) | undefined,
    abort: undefined as AbortController | undefined,
  }

  const view = (): MigrationView => {
    if (state.open) return { phase: "open" }
    if (!state.card) return { phase: "checking" }
    return { phase: "card", card: state.card, error: state.error, busy: state.busy !== undefined }
  }

  const emit = () => {
    const next = view()
    const text = JSON.stringify(next)
    if (text === state.last) return
    state.last = text
    listeners.forEach((listener) => listener(next))
  }

  const setCard = (card: MigrationCard) => {
    state.card = card
    emit()
  }

  /** Lets the lease go: the questions are answered, the window closes, or another client started the move. */
  const releaseLease = () => {
    lease.abort?.abort()
    lease.abort = undefined
    const release = lease.release
    lease.release = undefined
    void release?.().catch((error: unknown) => input.log(`Migration welcome lease: ${describe(error)}`))
  }

  /** Moves the card to what the status calls for. Questions already open stay as they are while the move is pending. */
  const follow = (snapshot: MigrationSnapshot) => {
    if (state.disposed || snapshot.phase === "checking") return
    const status = snapshot.status
    if (snapshot.unavailable) {
      state.error = { kind: "lost" }
      if (!state.card) setCard({ kind: "checking" })
      else emit()
      return
    }
    state.error = undefined
    if (state.busy && status?.state !== state.busy) state.busy = undefined
    if (snapshot.phase === "open" || !status) return opened(status)
    state.open = false
    if (status.state === "pending" && !status.elsewhere) {
      pending()
      return emit()
    }
    releaseLease()
    if (status.elsewhere) return setCard({ kind: "elsewhere" })
    setCard({ kind: status.state === "failed" ? "failed" : "running", status })
  }

  /** The server serves everything. A card that showed the move ends on the report; otherwise the app opens at once. */
  const opened = (status: KiloMigrationRpc.Status | undefined) => {
    releaseLease()
    if (!state.card || status?.state !== "done") return openApp()
    void showReport()
  }

  const openApp = () => {
    state.open = true
    emit()
  }

  const pending = () => {
    if (!state.attached) return setCard({ kind: "checking" })
    if (state.card?.kind === "ask") return
    if (lease.release) return void ask()
    if (lease.abort) return
    if (state.card?.kind !== "waiting") setCard({ kind: "checking" })
    const abort = new AbortController()
    lease.abort = abort
    input
      .lease({ signal: abort.signal, onWait: () => !abort.signal.aborted && setCard({ kind: "waiting" }) })
      .then((release) => {
        if (abort.signal.aborted || state.disposed) return void release().catch(() => undefined)
        lease.release = release
        return ask()
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted || state.disposed) return
        input.log(`Migration welcome lease: ${describe(error)}`)
        lease.abort = undefined
        state.error = { kind: "failed", message: describe(error) }
        emit()
        setTimeout(() => follow(input.watch.snapshot()), retry)
      })
  }

  const ask = async () => {
    const window = (days: number) => input.api.inspect({ since: new Date(now() - days * DAY).toISOString() })
    const found = await Promise.all([input.api.inspect({}), window(14), window(30)]).catch((error: unknown) => {
      input.log(`Migration inspect: ${describe(error)}`)
      return undefined
    })
    if (state.disposed || !lease.release) return
    // The server is away or still loading the plugin: ask again.
    if (!found) return void setTimeout(() => follow(input.watch.snapshot()), retry)
    const [inventory, twoWeeks, month] = found
    // Another client confirmed the move since the status was read; the watch moves the card on.
    if (inventory.state !== "pending" || state.card?.kind === "ask") return
    setCard({
      kind: "ask",
      step: "sessions",
      inventory,
      counts: { twoWeeks: twoWeeks.selected?.count ?? 0, month: month.selected?.count ?? 0 },
      left: {
        all: { sessions: 0, worktrees: 0 },
        twoWeeks: behind(inventory, twoWeeks),
        month: behind(inventory, month),
        none: { sessions: inventory.sessions.count, worktrees: inventory.agentManager?.worktrees ?? 0 },
      },
      answers: {},
    })
  }

  const showReport = async () => {
    if (state.reporting || state.card?.kind === "done") return
    state.reporting = true
    while (!state.disposed) {
      const report = await input.api.report().catch((error: unknown) => {
        input.log(`Migration report: ${describe(error)}`)
        return undefined
      })
      if (report) {
        state.reporting = false
        return setCard({ kind: "done", report })
      }
      await new Promise((resolve) => setTimeout(resolve, retry))
    }
  }

  /** Records an answer, or goes back one question, and moves to the question that follows. */
  const answer = (change: (answers: MigrationAnswers) => MigrationAnswers | undefined) => {
    const card = state.card
    if (card?.kind !== "ask" || state.busy) return
    const answers = change(card.answers)
    if (!answers) return
    state.error = undefined
    setCard({ ...card, step: step(answers), answers, notReady: undefined })
  }

  /** Calls `start` or `resume`; the watch moves the card on once the server confirms it. */
  const call = (from: KiloMigrationRpc.State, run: () => Promise<unknown>) => {
    if (state.busy) return
    state.busy = from
    state.error = undefined
    emit()
    void run().catch((cause: unknown) => {
      if (state.disposed || state.busy !== from) return
      state.error = explain(cause)
      state.busy = undefined
      emit()
    })
  }

  const start = () => {
    const card = state.card
    if (card?.kind !== "ask" || card.answers.sessions === undefined || card.answers.backup === undefined) return
    const choices = { sessions: choice(card.answers.sessions, now()), backup: card.answers.backup }
    call("pending", () => input.api.start(choices))
  }

  const act = (action: MigrationAction) => {
    if (action.kind === "sessions")
      return answer((answers) =>
        state.card?.kind === "ask"
          ? { ...answers, sessions: action.value, left: state.card.left[action.value] }
          : undefined,
      )
    if (action.kind === "backup") return answer((answers) => ({ ...answers, backup: action.value }))
    if (action.kind === "back") return answer(back)
    if (action.kind === "start") return start()
    if (action.kind === "notReady") return notReady()
    if (action.kind === "resume" && state.card?.kind === "failed")
      return call("failed", () => input.api.resume(action.backup ? { backup: action.backup } : {}))
    if (action.kind === "continue" && state.card?.kind === "done") return openApp()
  }

  /** Not ready: nothing changes, and the card stays with the questions from the start. */
  const notReady = () => {
    const card = state.card
    if (card?.kind !== "ask" || state.busy) return
    state.error = undefined
    setCard({ ...card, step: "sessions", answers: {}, notReady: true })
  }

  const stop = input.watch.onChange(follow)

  return {
    view,
    onChange(listener: (view: MigrationView) => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** The sidebar asks for the card: follow the status, and take the lease while the move is pending. */
    start() {
      input.watch.start()
      if (state.attached) return
      state.attached = true
      follow(input.watch.snapshot())
    },
    act,
    dispose() {
      state.disposed = true
      stop()
      releaseLease()
      listeners.clear()
    },
  }
}

export type MigrationWelcome = ReturnType<typeof createMigrationWelcome>

function behind(inventory: KiloMigrationRpc.Inventory, found: KiloMigrationRpc.Inventory): MigrationLeft {
  return {
    sessions: inventory.sessions.count - (found.selected?.count ?? 0),
    worktrees: found.agentManager?.outside ?? 0,
  }
}

function step(answers: MigrationAnswers): MigrationStep {
  if (answers.sessions === undefined) return "sessions"
  if (answers.backup === undefined) return "backup"
  return "ready"
}

function back(answers: MigrationAnswers): MigrationAnswers | undefined {
  if (answers.backup !== undefined) return { sessions: answers.sessions, left: answers.left }
  if (answers.sessions !== undefined) return {}
  return undefined
}

/** The session choice the server takes; a window counts back from `now`. */
export function choice(pick: MigrationSessionPick, now: number): KiloMigrationRpc.SessionChoice {
  if (pick === "all" || pick === "none") return { kind: pick }
  const days = pick === "twoWeeks" ? 14 : 30
  return { kind: "since", since: new Date(now - days * DAY).toISOString() }
}

/** A refusal of `start` or `resume`; nothing when another client started or resumed the move first. */
export function explain(cause: unknown): MigrationError | undefined {
  if (retryable(cause)) return { kind: "lost" }
  const refused = refusal(cause)
  if (!refused) return { kind: "failed", message: describe(cause) }
  if (refused.type === "already_started" || refused.type === "not_resumable" || refused.type === "no_v1_data") return
  if (refused.type === "v1_running")
    return {
      kind: "running",
      programs: Array.isArray(refused.data) ? refused.data.filter((item) => typeof item === "string") : [],
    }
  if (refused.type === "insufficient_space" && space(refused.data))
    return { kind: "space", required: refused.data.required, available: refused.data.available }
  if (refused.type === "invalid_choice") return { kind: "invalidChoice", message: refused.message }
  return { kind: "failed", message: refused.message }
}

/** An error of the contract, as the RPC client throws it. */
function refusal(error: unknown) {
  if (typeof error !== "object" || error === null || !("type" in error) || typeof error.type !== "string") return
  const message = "message" in error && typeof error.message === "string" ? error.message : error.type
  return { type: error.type, message, data: "data" in error ? error.data : undefined }
}

/** The server is away (it starts again on `kilo.db` during the move) or hasn't loaded the migration plugin yet. */
function retryable(error: unknown) {
  if (error instanceof ClientError || isServiceUnavailableError(error)) return true
  return refusal(error)?.type === "rpc.unavailable"
}

function space(data: unknown): data is { required: number; available: number } {
  return (
    typeof data === "object" &&
    data !== null &&
    "required" in data &&
    typeof data.required === "number" &&
    "available" in data &&
    typeof data.available === "number"
  )
}

function describe(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message)
  return String(error)
}

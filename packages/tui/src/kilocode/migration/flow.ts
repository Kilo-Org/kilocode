// What the TUI's welcome does, as a client of the `kilocode.migration` RPC: it follows the status, asks the welcome
// questions in one window only (the one that holds the lease), starts or resumes the move, and ends on the report.
// The API, the lease and the clock are passed in, so the story and the tests drive it with fixtures.
export * as MigrationFlow from "./flow"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { batch, createSignal, onCleanup } from "solid-js"
import { MigrationApi } from "./api"
import { MigrationCopy } from "@kilocode/kilo-i18n/migration"

type Status = KiloMigrationRpc.Status

export type Step = "sessions" | "backup" | "ready"

/** What a session choice leaves behind: sessions, and Agent Manager worktrees that lose a conversation. */
export type Left = { readonly sessions: number; readonly worktrees: number }

export type Answers = {
  readonly sessions?: KiloMigrationRpc.SessionChoice
  /** Set with `sessions`. */
  readonly left?: Left
  readonly backup?: boolean
}

export type Phase =
  | { readonly kind: "checking" }
  | { readonly kind: "waiting" }
  | {
      readonly kind: "ask"
      readonly step: Step
      readonly inventory: KiloMigrationRpc.Inventory
      /** The sessions of the last 2 weeks and 30 days, and what each window leaves behind. */
      readonly counts: { readonly twoWeeks: number; readonly month: number }
      readonly left: { readonly twoWeeks: Left; readonly month: Left }
      readonly answers: Answers
    }
  | { readonly kind: "running"; readonly status: Status }
  /** The move runs on another session store; this window only says so, with no action but Quit. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "failed"; readonly status: Status }
  | { readonly kind: "done"; readonly report: KiloMigrationRpc.Report }

/** Takes the lease of the welcome questions; resolves with its release once this window holds it. */
export type Lease = (input: { signal: AbortSignal; onWait: () => void }) => Promise<() => Promise<void>>

export type Options = {
  readonly api: MigrationApi.Api
  readonly lease: Lease
  /** Called when the machine has moved (or never had v1 data): the app takes over. */
  readonly onMoved: () => void
  readonly interval?: number
  readonly now?: () => number
}

const DAY = 86_400_000

/** The welcome's state and actions. Polls the status until the window closes. */
export function create(options: Options) {
  const interval = options.interval ?? 1_000
  const now = options.now ?? Date.now
  const [phase, setPhase] = createSignal<Phase>({ kind: "checking" })
  const [away, setAway] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  /**
   * The state of the last status read, and the state an in-flight start or resume acts from: an error clears when the
   * status moves on, not on every poll of the same state.
   */
  const seen = {
    state: undefined as Status["state"] | undefined,
    acting: undefined as Status["state"] | undefined,
  }
  const abort = new AbortController()
  const questions = new AbortController()
  const held = { release: undefined as (() => Promise<void>) | undefined, asking: false }
  function leave() {
    questions.abort()
    void held.release?.().catch(() => {})
    held.release = undefined
  }
  onCleanup(() => {
    abort.abort()
    leave()
  })

  /** Moves to the phase `status` calls for. Questions already open stay as they are while the move is pending. */
  async function apply(status: Status) {
    if (abort.signal.aborted) return
    if (status.state !== seen.state) {
      seen.state = status.state
      seen.acting = undefined
      setError(undefined)
    }
    if (status.state !== "pending" || status.elsewhere) leave()
    if (status.elsewhere) return setPhase({ kind: "elsewhere" })
    if (status.state === "no_v1_data") return options.onMoved()
    if (status.state === "done") {
      if (phase().kind !== "done") setPhase({ kind: "done", report: await options.api.report() })
      return
    }
    if (status.state === "failed") return setPhase({ kind: "failed", status })
    if (status.state === "pending") return pending()
    setPhase({ kind: "running", status })
  }

  async function pending() {
    if (questions.signal.aborted || phase().kind === "ask") return
    if (held.release) return ask()
    if (held.asking) return
    held.asking = true
    options
      .lease({ signal: questions.signal, onWait: () => !questions.signal.aborted && setPhase({ kind: "waiting" }) })
      .then((release) => {
        if (questions.signal.aborted) return release()
        held.release = release
        return ask()
      })
      .catch(() => {})
      .finally(() => (held.asking = false))
  }

  async function ask() {
    const window = (days: number) => options.api.inspect({ since: new Date(now() - days * DAY).toISOString() })
    const [inventory, twoWeeks, month] = await Promise.all([options.api.inspect({}), window(14), window(30)])
    if (questions.signal.aborted || inventory.state !== "pending") return
    const left = (found: KiloMigrationRpc.Inventory): Left => ({
      sessions: inventory.sessions.count - (found.selected?.count ?? 0),
      worktrees: found.agentManager?.outside ?? 0,
    })
    setPhase({
      kind: "ask",
      step: "sessions",
      inventory,
      counts: { twoWeeks: twoWeeks.selected?.count ?? 0, month: month.selected?.count ?? 0 },
      left: { twoWeeks: left(twoWeeks), month: left(month) },
      answers: {},
    })
  }

  async function poll() {
    while (!abort.signal.aborted) {
      const status = await options.api.status().catch((cause: unknown) => {
        if (MigrationApi.retryable(cause)) setAway(true)
        else setError(MigrationApi.refusal(cause)?.message ?? String(cause))
        return undefined
      })
      if (status) {
        setAway(false)
        await apply(status).catch(() => {})
      }
      await new Promise((resolve) => setTimeout(resolve, interval))
    }
  }
  void poll()

  /** Records an answer and goes to the next question. */
  function answer(value: Answers) {
    const current = phase()
    if (current.kind !== "ask") return
    const answers = { ...current.answers, ...value }
    const step: Step = answers.sessions === undefined ? "sessions" : answers.backup === undefined ? "backup" : "ready"
    batch(() => {
      setError(undefined)
      setPhase({ ...current, step, answers })
    })
  }

  /** Goes back one question, forgetting its answer. */
  function back() {
    const current = phase()
    if (current.kind !== "ask" || current.step === "sessions") return
    const step: Step = current.step === "ready" ? "backup" : "sessions"
    const answers = step === "backup" ? { sessions: current.answers.sessions, left: current.answers.left } : {}
    batch(() => {
      setError(undefined)
      setPhase({ ...current, step, answers })
    })
  }

  /** Calls `start` or `resume`; the poll moves on to the progress when the server confirms it. */
  async function act(from: Status["state"], call: () => Promise<Status>) {
    if (busy()) return
    setBusy(true)
    setError(undefined)
    seen.acting = from
    const status = await call()
      .catch((cause: unknown) => {
        // A rejection after the status left `from` would restore a refusal that no longer applies.
        if (seen.acting === from) setError(explain(cause))
        return undefined
      })
      .finally(() => setBusy(false))
    if (status) await apply(status).catch(() => {})
  }

  function start() {
    const current = phase()
    if (current.kind !== "ask" || current.answers.sessions === undefined || current.answers.backup === undefined) return
    const choices = { sessions: current.answers.sessions, backup: current.answers.backup }
    return act("pending", () => options.api.start({ choices }))
  }

  return {
    phase,
    away,
    error,
    busy,
    answer,
    back,
    start,
    /** Resumes; after a failed backup check, with the user's choice (none checks again). */
    resume: (backup?: KiloMigrationRpc.BackupChoice) => act("failed", () => options.api.resume(backup ? { backup } : {})),
    /** The move finished and the user moves on to the app. */
    finish: () => options.onMoved(),
  }
}

export type Flow = ReturnType<typeof create>

/** A refusal of `start` or `resume`, for people; nothing when another window started or resumed the move first. */
export function explain(cause: unknown) {
  if (MigrationApi.retryable(cause)) return MigrationCopy.text("tui.migration.error.lost")
  const refused = MigrationApi.refusal(cause)
  if (!refused) return String(cause)
  if (refused.type === "already_started" || refused.type === "not_resumable") return undefined
  if (refused.type === "v1_running") {
    const programs = Array.isArray(refused.data) ? refused.data.filter((item) => typeof item === "string") : []
    return [MigrationCopy.text("tui.migration.error.running"), ...programs.map((name) => `  ${name}`)].join("\n")
  }
  if (refused.type === "insufficient_space" && space(refused.data))
    return MigrationCopy.text("cli.migrate.error.space", {
      required: MigrationCopy.size(refused.data.required),
      available: MigrationCopy.size(refused.data.available),
    })
  if (refused.type === "invalid_choice")
    return MigrationCopy.text("cli.migrate.error.invalidChoice", { message: refused.message })
  return MigrationCopy.text("cli.migrate.error.failed", { message: refused.message })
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

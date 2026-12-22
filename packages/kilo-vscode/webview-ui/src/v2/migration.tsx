// The sidebar while the machine still has to move to Kilo v2. The server serves only the move then, so the app (its
// data layer, session list, work style picker and banners) mounts only once the host says the move is done and the
// user moved on. Until then the sidebar shows the welcome card the host runs (src/migration-welcome.ts): the
// questions, the progress, the report, and a failure with resume and the restore steps. The webview only shows the
// card and posts the user's answers; the host makes the calls.
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { createSignal, For, Match, onCleanup, onMount, Show, Switch, type ParentComponent } from "solid-js"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import type {
  MigrationAction,
  MigrationCard,
  MigrationError,
  MigrationSessionPick,
  MigrationView,
} from "../../../src/shared/migration-state"
import { useLanguage } from "../context/language"
import { useVSCode } from "../context/vscode"
import "../styles/migration.css"

type Language = ReturnType<typeof useLanguage>
type Act = (action: MigrationAction) => void
type Ask = Extract<MigrationCard, { kind: "ask" }>

/** Where the restore steps are published; the backup's README.txt carries the same steps with this machine's paths. */
const RESTORE_URL = "https://kilo.ai/docs/getting-started/restore-v1"

/**
 * Mounts `children` once the move is done. Until the first answer the sidebar waits: an app mounted on a server that
 * turns out to serve only the move makes calls it refuses and keeps their failures after the move.
 */
export const MigrationGate: ParentComponent = (props) => {
  const vscode = useVSCode()
  const seen = (window as unknown as { KILO_MIGRATION_OPEN?: boolean }).KILO_MIGRATION_OPEN !== false
  const [view, setView] = createSignal<MigrationView>({ phase: "checking" })
  const stop = vscode.onMessage((message) => {
    if (message.type === "migrationState") setView(message.view)
  })
  onCleanup(stop)
  onMount(() => vscode.postMessage({ type: "requestMigrationState" }))
  const open = () => view().phase === "open" || (view().phase === "checking" && seen)
  const act: Act = (action) => vscode.postMessage({ type: "migrationAction", action })
  return (
    <Show when={open()} fallback={<Welcome view={view()} act={act} />}>
      {props.children}
    </Show>
  )
}

function Welcome(props: { view: MigrationView; act: Act }) {
  const language = useLanguage()
  const card = (): MigrationCard => (props.view.phase === "card" ? props.view.card : { kind: "checking" })
  const busy = () => props.view.phase === "card" && props.view.busy === true
  const error = () => (props.view.phase === "card" ? props.view.error : undefined)
  return (
    <section class="kilo-migration" data-phase={card().kind} aria-live="polite" aria-busy={busy()}>
      <Header kind={card().kind} title={language.t("tui.migration.title")} />
      <Switch>
        <Match when={card().kind === "checking"}>
          <p class="kilo-migration-note">{language.t("tui.migration.checking")}</p>
        </Match>
        <Match when={card().kind === "waiting"}>
          <p class="kilo-migration-note">{language.t("tui.migration.waiting")}</p>
          <Warning text={language.t("migration.warning.clients")} />
        </Match>
        <Match when={ask(card())}>{(current) => <Questions card={current()} busy={busy()} act={props.act} />}</Match>
        <Match when={running(card())}>{(current) => <Progress status={current().status} />}</Match>
        <Match when={card().kind === "elsewhere"}>
          <p class="kilo-migration-note">{language.t("migration.elsewhere")}</p>
        </Match>
        <Match when={failed(card())}>
          {(current) => <Failed status={current().status} busy={busy()} act={props.act} />}
        </Match>
        <Match when={done(card())}>{(current) => <Report report={current().report} act={props.act} />}</Match>
      </Switch>
      <Show when={error()}>{(current) => <p class="kilo-migration-error">{explain(language, current())}</p>}</Show>
    </section>
  )
}

function Header(props: { kind: MigrationCard["kind"]; title: string }) {
  const icon = () => {
    if (props.kind === "done") return "circle-check"
    if (props.kind === "failed") return "circle-ban-sign"
    return "download"
  }
  return (
    <div class="kilo-migration-header">
      <span class="kilo-migration-icon" data-busy={props.kind === "running" ? "" : undefined}>
        <Icon name={icon()} size="small" />
      </span>
      <h2 class="kilo-migration-title">{props.title}</h2>
    </div>
  )
}

function Questions(props: { card: Ask; busy: boolean; act: Act }) {
  const language = useLanguage()
  return (
    <>
      <p>{language.t("tui.migration.intro")}</p>
      <Show when={props.card.notReady}>
        <p class="kilo-migration-note">{language.t("vscode.migration.notReady.note")}</p>
      </Show>
      <Found inventory={props.card.inventory} />
      <Show when={props.card.step === "ready"}>
        <ul class="kilo-migration-warnings">
          <For each={warnings(language, props.card)}>{(line) => <Warning text={line} item />}</For>
        </ul>
      </Show>
      <p class="kilo-migration-question">{question(language, props.card)}</p>
      <div class="kilo-migration-choices" data-step={props.card.step}>
        <For each={choices(language, props.card)}>
          {(choice) => (
            <Button
              variant={choice.primary ? "primary" : "secondary"}
              size="small"
              disabled={props.busy}
              onClick={() => props.act(choice.action)}
            >
              {choice.label}
            </Button>
          )}
        </For>
      </div>
      <Show when={props.card.step !== "sessions"}>
        <div class="kilo-migration-actions">
          <Button variant="ghost" size="small" disabled={props.busy} onClick={() => props.act({ kind: "back" })}>
            {language.t("vscode.migration.back")}
          </Button>
        </div>
      </Show>
    </>
  )
}

/** What `inspect` found: the sessions, then each kind of thing by how the move handles it. */
function Found(props: { inventory: KiloMigrationRpc.Inventory }) {
  const language = useLanguage()
  const sessions = () => props.inventory.sessions
  const groups = () => {
    const ids = (handling: KiloMigrationRpc.Item["handling"]) =>
      props.inventory.items.filter((item) => item.handling === handling).map((item) => item.id)
    return [
      ["cli.migrate.found.convert", ids("convert")],
      ["migration.items.carried", ids("carry")],
      ["migration.items.dropped", ids("drop")],
    ] as const
  }
  return (
    <div class="kilo-migration-found">
      <p class="kilo-migration-subtitle">{language.t("cli.migrate.found.title")}</p>
      <p class="kilo-migration-note">
        {sessions().count === 0
          ? language.t("cli.migrate.found.noSessions")
          : language.t("cli.migrate.found.sessions", {
              count: sessions().count,
              oldest: sessions().oldest?.slice(0, 10) ?? "?",
              newest: sessions().newest?.slice(0, 10) ?? "?",
              size: size(sessions().bytes),
            })}
      </p>
      <p class="kilo-migration-note">{language.t("cli.migrate.found.carry")}</p>
      <For each={groups().filter(([, items]) => items.length > 0)}>
        {([key, items]) => <p class="kilo-migration-note">{language.t(key, { items: items.join(", ") })}</p>}
      </For>
    </div>
  )
}

function Progress(props: { status: KiloMigrationRpc.Status }) {
  const language = useLanguage()
  const fraction = () => {
    const progress = props.status.progress
    if (!progress) return undefined
    return progress.total === 0 ? 1 : Math.min(1, progress.done / progress.total)
  }
  return (
    <>
      <p class="kilo-migration-subtitle">{language.t("tui.migration.running")}</p>
      <Warning text={language.t("migration.warning.clients")} />
      <p>{progressLine(language, props.status)}</p>
      <Bar value={fraction()} />
      <p class="kilo-migration-note">{language.t("tui.migration.quitHint")}</p>
    </>
  )
}

function Failed(props: { status: KiloMigrationRpc.Status; busy: boolean; act: Act }) {
  const language = useLanguage()
  const error = () => props.status.error
  return (
    <>
      <p class="kilo-migration-error">
        {language.t("migration.failed", {
          step: stepLabel(language, error()?.during ?? "failed"),
          message: error()?.message ?? "",
        })}
      </p>
      <For each={checkLines(language, error()?.backup)}>{(line) => <p class="kilo-migration-error">{line}</p>}</For>
      <Show when={!error()?.resumable}>
        <p class="kilo-migration-error">{language.t("migration.notResumable")}</p>
      </Show>
      <Warning text={language.t("migration.warning.clients")} />
      <p class="kilo-migration-note">{restore(language, props.status.backup)}</p>
      <Show when={error()?.resumable}>
        <div class="kilo-migration-actions">
          <For each={resumeChoices(error()?.backup)}>
            {(choice, index) => (
              <Button
                variant={index() === 0 ? "primary" : "secondary"}
                size="small"
                disabled={props.busy}
                onClick={() => props.act({ kind: "resume", ...(choice.backup ? { backup: choice.backup } : {}) })}
              >
                {language.t(choice.key)}
              </Button>
            )}
          </For>
        </div>
      </Show>
    </>
  )
}

/**
 * The buttons of a resumable failure: after a failed backup check, the user's choices with the recommended one first
 * (Decision, 2026-12-16); otherwise Resume.
 */
function resumeChoices(check: KiloMigrationRpc.BackupCheck | undefined) {
  const choice = (
    key: "migration.backup.choice.new" | "migration.backup.choice.retry" | "migration.backup.choice.none" | "migration.backup.choice.keep" | "tui.migration.resume",
    backup?: KiloMigrationRpc.BackupChoice,
  ) => ({ key, backup })
  if (check?.case === "damaged")
    return [
      choice("migration.backup.choice.new", "new"),
      choice("migration.backup.choice.retry"),
      choice("migration.backup.choice.none", "none"),
    ]
  if (check?.case === "outdated")
    return [choice("migration.backup.choice.new", "new"), choice("migration.backup.choice.keep", "keep")]
  return [choice("tui.migration.resume")]
}

/** What a failed backup check found, in the user's words. */
function checkLines(language: Language, check: KiloMigrationRpc.BackupCheck | undefined) {
  if (!check) return []
  if (check.case === "wrong")
    return [
      language.t("migration.backup.wrong", { path: check.path, found: check.found ?? "", expected: check.expected ?? "" }),
    ]
  if (check.case === "damaged")
    return [
      language.t("migration.backup.damaged", { path: check.path }),
      language.t("migration.backup.files", { files: (check.files ?? []).join(", ") }),
    ]
  return [
    language.t("migration.backup.outdated", { date: (check.backedUpAt ?? "").slice(0, 10) }),
    language.t("migration.backup.updated", { count: check.updated ?? 0 }),
    language.t("migration.backup.outdatedWhy"),
  ]
}

function Report(props: { report: KiloMigrationRpc.Report; act: Act }) {
  const language = useLanguage()
  return (
    <>
      <p class="kilo-migration-subtitle">{language.t("migration.done")}</p>
      <ul class="kilo-migration-report">
        <For each={reportLines(language, props.report)}>
          {(line) => <li data-indent={line.indent ? "" : undefined}>{line.text}</li>}
        </For>
      </ul>
      <div class="kilo-migration-actions">
        <Button variant="primary" size="small" onClick={() => props.act({ kind: "continue" })}>
          {language.t("tui.migration.continue")}
        </Button>
      </div>
    </>
  )
}

function Warning(props: { text: string; item?: boolean }) {
  const content = (
    <>
      <Icon name="warning" size="small" />
      <span>{props.text}</span>
    </>
  )
  return (
    <Show when={props.item} fallback={<p class="kilo-migration-warning">{content}</p>}>
      <li class="kilo-migration-warning">{content}</li>
    </Show>
  )
}

/** A progress bar: indeterminate while the server reports no progress (the restart), filled otherwise. */
function Bar(props: { value?: number }) {
  return (
    <div
      class="kilo-migration-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.value === undefined ? undefined : Math.round(props.value * 100)}
      data-indeterminate={props.value === undefined ? "" : undefined}
    >
      <div
        class="kilo-migration-bar-fill"
        style={props.value === undefined ? {} : { width: `${props.value * 100}%` }}
      />
    </div>
  )
}

const ask = (card: MigrationCard) => (card.kind === "ask" ? card : undefined)
const running = (card: MigrationCard) => (card.kind === "running" ? card : undefined)
const failed = (card: MigrationCard) => (card.kind === "failed" ? card : undefined)
const done = (card: MigrationCard) => (card.kind === "done" ? card : undefined)

function question(language: Language, card: Ask) {
  if (card.step === "sessions") return language.t("cli.migrate.ask.sessions")
  if (card.step === "backup")
    return language.t("cli.migrate.ask.backup", {
      size: size(card.inventory.backup.bytes),
      free: size(card.inventory.freeBytes),
    })
  return language.t("cli.migrate.ask.ready")
}

type Choice = { readonly label: string; readonly action: MigrationAction; readonly primary?: boolean }

function choices(language: Language, card: Ask): Choice[] {
  if (card.step === "sessions") {
    const pick = (value: MigrationSessionPick, label: string): Choice => ({
      label,
      action: { kind: "sessions", value },
    })
    return [
      pick("all", language.t("cli.migrate.ask.sessions.all", { count: card.inventory.sessions.count })),
      pick("twoWeeks", language.t("cli.migrate.ask.sessions.twoWeeks", { count: card.counts.twoWeeks })),
      pick("month", language.t("cli.migrate.ask.sessions.month", { count: card.counts.month })),
      pick("none", language.t("cli.migrate.ask.sessions.none")),
    ]
  }
  if (card.step === "backup")
    return [
      { label: language.t("tui.migration.backup.yes"), action: { kind: "backup", value: true } },
      { label: language.t("tui.migration.backup.no"), action: { kind: "backup", value: false } },
    ]
  return [
    { label: language.t("tui.migration.start"), action: { kind: "start" }, primary: true },
    { label: language.t("vscode.migration.notReady"), action: { kind: "notReady" } },
  ]
}

/** The warnings before the user confirms, as on every welcome screen. */
function warnings(language: Language, card: Ask) {
  const left = card.answers.left ?? { sessions: 0, worktrees: 0 }
  const backup = card.answers.backup === true
  return [
    ...(left.sessions > 0
      ? [language.t(backup ? "migration.warning.leftInBackup" : "migration.warning.leftLost")]
      : []),
    ...(left.worktrees > 0 ? [language.t("migration.warning.worktrees", { count: left.worktrees })] : []),
    ...(backup ? [] : [language.t("migration.warning.noBackup")]),
    language.t("migration.warning.update"),
    language.t("migration.warning.clients"),
  ]
}

const STEPS = {
  backing_up: "migration.step.backing_up",
  restarting: "migration.step.restarting",
  converting: "migration.step.converting",
  cleaning: "migration.step.cleaning",
} as const

function stepLabel(language: Language, state: KiloMigrationRpc.State) {
  return state in STEPS ? language.t(STEPS[state as keyof typeof STEPS]) : state
}

function progressLine(language: Language, status: KiloMigrationRpc.Status) {
  const label = stepLabel(language, status.state)
  const current = status.progress
  if (!current) return language.t("cli.migrate.progress.step", { step: label })
  if (current.unit === "sessions")
    return language.t("cli.migrate.progress.sessions", { step: label, done: current.done, total: current.total })
  return language.t("cli.migrate.progress.bytes", {
    step: label,
    percent: current.total === 0 ? 100 : Math.floor((current.done / current.total) * 100),
    done: size(current.done),
    total: size(current.total),
  })
}

/** The report, line by line: sessions, items by result, the Agent Manager worktrees, the backup and the restore steps. */
function reportLines(language: Language, report: KiloMigrationRpc.Report) {
  const line = (text: string, indent?: boolean) => ({ text, indent })
  const results = [
    ["converted", "migration.items.converted"],
    ["carried", "migration.items.carried"],
    ["dropped", "migration.items.dropped"],
    ["excluded", "migration.items.excluded"],
    ["failed", "migration.items.failed"],
  ] as const
  const items = results.flatMap(([result, key]) => {
    const ids = report.items
      .filter((item) => item.result === result)
      .map((item) => (result === "failed" && item.detail ? `${item.id} (${item.detail})` : item.id))
    return ids.length > 0 ? [line(language.t(key, { items: ids.join(", ") }))] : []
  })
  const worktrees = report.worktrees ?? []
  const backup = report.backup
  return [
    line(
      language.t("migration.report.sessions", {
        moved: report.sessions.moved,
        left: report.sessions.left,
        skipped: report.sessions.skipped.length,
      }),
    ),
    ...report.sessions.skipped.map((skipped) =>
      line(
        language.t("migration.report.skipped", { session: skipped.title ?? skipped.sessionID, reason: skipped.reason }),
        true,
      ),
    ),
    ...items,
    ...(worktrees.length > 0 ? [line(language.t("migration.report.worktrees"))] : []),
    ...worktrees.map((worktree) =>
      line(
        language.t("migration.report.worktree", {
          name: worktree.branch ?? basename(worktree.path),
          path: worktree.path,
          count: worktree.sessions,
        }),
        true,
      ),
    ),
    ...(backup?.aside ?? []).map((aside) => line(language.t("migration.report.backupAside", { path: aside }))),
    ...(backup?.declined ? [line(language.t("migration.report.backupDeclined"))] : []),
    backup?.state === "passed"
      ? line(language.t("migration.report.backup", { path: backup.path, size: size(backup.bytes ?? 0) }))
      : line(language.t("migration.report.noBackup")),
    ...(backup?.state === "passed" && backup.outdated ? [line(language.t("migration.report.backupOutdated"))] : []),
    ...(backup?.state === "passed" ? [line(restore(language, backup))] : []),
  ]
}

/** The restore steps: the backup's README with this machine's paths when the backup passed, else the web page. */
function restore(language: Language, backup: KiloMigrationRpc.Backup | undefined) {
  if (backup?.state === "passed")
    return language.t("migration.restore.backup", { readme: join(backup.path, "README.txt"), url: RESTORE_URL })
  return language.t("migration.restore.web", { url: RESTORE_URL })
}

function explain(language: Language, error: MigrationError) {
  if (error.kind === "lost") return language.t("tui.migration.error.lost")
  if (error.kind === "running")
    return [language.t("tui.migration.error.running"), ...error.programs.map((name) => `  ${name}`)].join("\n")
  if (error.kind === "space")
    return language.t("cli.migrate.error.space", { required: size(error.required), available: size(error.available) })
  if (error.kind === "invalidChoice") return language.t("cli.migrate.error.invalidChoice", { message: error.message })
  return language.t("cli.migrate.error.failed", { message: error.message })
}

const UNITS = ["B", "KB", "MB", "GB", "TB"]

/** A byte count for people: `512 B`, `1.5 MB`, `46.9 GB`, as the TUI and `kilo migrate` show it. */
function size(bytes: number) {
  const index = Math.min(UNITS.length - 1, bytes > 0 ? Math.floor(Math.log(bytes) / Math.log(1024)) : 0)
  const value = bytes / 1024 ** index
  return `${index === 0 || value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${UNITS[index]}`
}

/** The server's paths use the server's separator; the webview has no `node:path`. */
function join(folder: string, name: string) {
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/"
  return `${folder.replace(/[\\/]+$/, "")}${separator}${name}`
}

function basename(file: string) {
  return (
    file
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? file
  )
}

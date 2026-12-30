// The TUI's move to Kilo v2. On a machine that still has to move, the server serves only the move, so the TUI shows
// these screens instead of the app (./api tells it at startup): the welcome questions, the progress, the report, and
// a failure with resume and the restore steps. The app, its prompt and its prompt history mount only once the move is
// done, so nothing writes v2's files before it.
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { Flock } from "@opencode/util/flock"
import path from "node:path"
import {
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  type Accessor,
  type ComponentProps,
  type JSX,
} from "solid-js"
import { useClient } from "../../context/client"
import { useExit } from "../../context/exit"
import { Keymap } from "../../context/keymap"
import { useTuiPaths } from "../../context/runtime"
import { ThemeProvider, useTheme } from "../../context/theme"
import { MigrationApi } from "./api"
import { MigrationCopy } from "./copy"
import { MigrationFlow } from "./flow"

type Theme = Omit<ComponentProps<typeof ThemeProvider>, "children">

/**
 * Shows the move instead of `children` while the startup check says the machine has to move. The app mounts once the
 * user continues from the report.
 */
export function KiloMigrationWelcome(
  props: Theme & { startup: { confirmed?: Accessor<boolean>; migration: Accessor<boolean>; directory: Accessor<string> }; children: JSX.Element },
) {
  const [moved, setMoved] = createSignal(false)
  return (
    <Show when={props.startup.confirmed?.() ?? true}>
      <Show when={props.startup.migration() && !moved()} fallback={props.children}>
        <ThemeProvider mode={props.mode} detecting={props.detecting} source={props.source}>
          <Connected directory={props.startup.directory()} onMoved={() => setMoved(true)} />
        </ThemeProvider>
      </Show>
    </Show>
  )
}

function Connected(props: { directory: string; onMoved: () => void }) {
  const client = useClient()
  const paths = useTuiPaths()
  const exit = useExit()
  const flow = MigrationFlow.create({
    api: MigrationApi.make(() => client.api, props.directory),
    lease: (input) =>
      Flock.acquire("kilo-migration-welcome", {
        dir: path.join(paths.state, "locks"),
        staleMs: 600_000,
        signal: input.signal,
        onWait: input.onWait,
        // The questions can stay open for as long as the user likes; the other windows wait for them.
        timeoutMs: 7 * 86_400_000,
      }).then((lease) => lease.release),
    onMoved: props.onMoved,
  })
  return <Welcome flow={flow} onQuit={() => exit()} />
}

/** The screens of one flow; the story renders it with a fixture flow. */
export function Welcome(props: { flow: MigrationFlow.Flow; onQuit: () => void }) {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()
  const width = createMemo(() => Math.max(20, Math.min(90, dimensions().width - 4)))
  Keymap.createLayer(() => ({
    mode: "global",
    commands: [{ bind: "ctrl+c", title: MigrationCopy.text("tui.migration.quit"), group: "Kilo", run: props.onQuit }],
  }))
  return (
    // On a short terminal the screen scrolls, kept at its bottom: the question, its choices and any error stay visible.
    <scrollbox
      width="100%"
      height="100%"
      stickyScroll
      stickyStart="bottom"
      backgroundColor={theme.background.base}
      scrollbarOptions={{ visible: false }}
      contentOptions={{ minHeight: "100%", alignItems: "center", justifyContent: "center" }}
    >
      <box width={width()} flexDirection="column" gap={1} paddingTop={1} paddingBottom={1}>
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
          {MigrationCopy.text("tui.migration.title")}
        </text>
        <Switch>
          <Match when={props.flow.phase().kind === "checking"}>
            <text fg={theme.text.muted}>{MigrationCopy.text("tui.migration.checking")}</text>
          </Match>
          <Match when={props.flow.phase().kind === "waiting"}>
            <text fg={theme.text.muted} wrapMode="word">
              {MigrationCopy.text("tui.migration.waiting")}
            </text>
            <Warning text={MigrationCopy.text("migration.warning.clients")} />
          </Match>
          <Match when={ask(props.flow.phase())}>
            {(phase) => <Questions flow={props.flow} phase={phase()} onQuit={props.onQuit} />}
          </Match>
          <Match when={running(props.flow.phase())}>{(phase) => <Progress status={phase().status} />}</Match>
          <Match when={props.flow.phase().kind === "elsewhere"}>
            <Elsewhere onQuit={props.onQuit} />
          </Match>
          <Match when={failed(props.flow.phase())}>
            {(phase) => <Failed flow={props.flow} status={phase().status} onQuit={props.onQuit} />}
          </Match>
          <Match when={done(props.flow.phase())}>
            {(phase) => <Report flow={props.flow} report={phase().report} />}
          </Match>
        </Switch>
        <Show when={props.flow.away()}>
          <text fg={theme.text.muted}>{MigrationCopy.text("tui.migration.away")}</text>
        </Show>
        <Show when={props.flow.error()}>
          {(message) => (
            <text fg={theme.text.feedback.error.base} wrapMode="word">
              {message()}
            </text>
          )}
        </Show>
      </box>
    </scrollbox>
  )
}

function Questions(props: {
  flow: MigrationFlow.Flow
  phase: Extract<MigrationFlow.Phase, { kind: "ask" }>
  onQuit: () => void
}) {
  const theme = useTheme()
  const choices = createMemo(() => options(props.phase, props.flow, props.onQuit))
  return (
    <box flexDirection="column" gap={1}>
      <text fg={theme.text.muted} wrapMode="word">
        {MigrationCopy.text("tui.migration.intro")}
      </text>
      <Found inventory={props.phase.inventory} />
      <Show when={props.phase.step === "ready"}>
        <For each={warnings(props.phase.answers)}>{(line) => <Warning text={line} />}</For>
      </Show>
      <text attributes={TextAttributes.BOLD} fg={theme.text.base} wrapMode="word">
        {question(props.phase)}
      </text>
      <Choices
        options={choices()}
        disabled={props.flow.busy()}
        onBack={props.flow.back}
        hint={MigrationCopy.text("tui.migration.hint")}
      />
    </box>
  )
}

function Found(props: { inventory: KiloMigrationRpc.Inventory }) {
  const theme = useTheme()
  const sessions = () => props.inventory.sessions
  return (
    <box flexDirection="column">
      <text fg={theme.text.base}>{MigrationCopy.text("cli.migrate.found.title")}</text>
      <text fg={theme.text.muted}>
        {sessions().count === 0
          ? MigrationCopy.text("cli.migrate.found.noSessions")
          : MigrationCopy.text("cli.migrate.found.sessions", {
              count: sessions().count,
              oldest: sessions().oldest?.slice(0, 10) ?? "?",
              newest: sessions().newest?.slice(0, 10) ?? "?",
              size: MigrationCopy.size(sessions().bytes),
            })}
      </text>
      <text fg={theme.text.muted}>{MigrationCopy.text("cli.migrate.found.carry")}</text>
    </box>
  )
}

type Option = { readonly label: string; readonly run: () => void }

/** A list of choices: the arrow keys move, enter picks, escape goes back. */
function Choices(props: { options: readonly Option[]; disabled?: boolean; onBack?: () => void; hint: string }) {
  const theme = useTheme()
  const [index, setIndex] = createSignal(0)
  const move = (delta: number) => setIndex((current) => (current + delta + props.options.length) % props.options.length)
  Keymap.createLayer(() => ({
    mode: "global",
    commands: [
      ...["up", "k"].map((bind) => ({ bind, title: "Previous", group: "Kilo", run: () => move(-1) })),
      ...["down", "j"].map((bind) => ({ bind, title: "Next", group: "Kilo", run: () => move(1) })),
      {
        bind: "return",
        title: "Choose",
        group: "Kilo",
        run: () => {
          if (props.disabled) return
          const picked = props.options[Math.min(index(), props.options.length - 1)]
          setIndex(0)
          picked?.run()
        },
      },
      { bind: "escape", title: "Back", group: "Kilo", run: () => props.onBack?.() },
    ],
  }))
  return (
    <box flexDirection="column">
      <For each={props.options}>
        {(option, at) => (
          <text fg={at() === index() ? theme.text.formfield.selected : theme.text.formfield.base}>
            {`${at() === index() ? "›" : " "} ${option.label}`}
          </text>
        )}
      </For>
      <text fg={theme.text.faint}>{props.hint}</text>
    </box>
  )
}

function Progress(props: { status: KiloMigrationRpc.Status }) {
  const theme = useTheme()
  const fraction = () => {
    const progress = props.status.progress
    if (!progress) return undefined
    return progress.total === 0 ? 1 : Math.min(1, progress.done / progress.total)
  }
  return (
    <box flexDirection="column" gap={1}>
      <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
        {MigrationCopy.text("tui.migration.running")}
      </text>
      <Warning text={MigrationCopy.text("migration.warning.clients")} />
      <text fg={theme.text.base}>{progressLine(props.status)}</text>
      <Show when={fraction() !== undefined}>
        <text>
          <span style={{ fg: theme.text.feedback.info.base }}>{"█".repeat(Math.round((fraction() ?? 0) * 40))}</span>
          <span style={{ fg: theme.text.faint }}>{"░".repeat(40 - Math.round((fraction() ?? 0) * 40))}</span>
        </text>
      </Show>
      <text fg={theme.text.faint} wrapMode="word">
        {MigrationCopy.text("tui.migration.quitHint")}
      </text>
    </box>
  )
}

function Elsewhere(props: { onQuit: () => void }) {
  const theme = useTheme()
  return (
    <box flexDirection="column" gap={1}>
      <text fg={theme.text.muted} wrapMode="word">
        {MigrationCopy.text("migration.elsewhere")}
      </text>
      <Choices
        options={[{ label: MigrationCopy.text("tui.migration.quit"), run: props.onQuit }]}
        hint={MigrationCopy.text("tui.migration.hint")}
      />
    </box>
  )
}

function Failed(props: { flow: MigrationFlow.Flow; status: KiloMigrationRpc.Status; onQuit: () => void }) {
  const theme = useTheme()
  const error = () => props.status.error
  const options = createMemo<Option[]>(() => {
    const check = error()?.backup
    const resume = (backup?: KiloMigrationRpc.BackupChoice) => () => props.flow.resume(backup)
    const choice = (key: MigrationCopy.Key, backup?: KiloMigrationRpc.BackupChoice) => ({
      label: MigrationCopy.text(key),
      run: resume(backup),
    })
    // After a failed backup check the user chooses what happens (Decision, 2026-12-16), the recommended choice first.
    const choices =
      !error()?.resumable
        ? []
        : check?.case === "damaged"
          ? [
              choice("migration.backup.choice.new", "new"),
              choice("migration.backup.choice.retry"),
              choice("migration.backup.choice.none", "none"),
            ]
          : check?.case === "outdated"
            ? [choice("migration.backup.choice.new", "new"), choice("migration.backup.choice.keep", "keep")]
            : [choice("tui.migration.resume")]
    return [...choices, { label: MigrationCopy.text("tui.migration.quit"), run: props.onQuit }]
  })
  return (
    <box flexDirection="column" gap={1}>
      <text fg={theme.text.feedback.error.base} wrapMode="word">
        {MigrationCopy.text("migration.failed", {
          step: stepLabel(error()?.during ?? "failed"),
          message: error()?.message ?? "",
        })}
      </text>
      <For each={checkLines(error()?.backup)}>
        {(line) => (
          <text fg={theme.text.feedback.error.base} wrapMode="word">
            {line}
          </text>
        )}
      </For>
      <Show when={!error()?.resumable}>
        <text fg={theme.text.feedback.error.base}>{MigrationCopy.text("migration.notResumable")}</text>
      </Show>
      <Warning text={MigrationCopy.text("migration.warning.clients")} />
      <text fg={theme.text.muted} wrapMode="word">
        {restore(props.status.backup)}
      </text>
      <Choices options={options()} disabled={props.flow.busy()} hint={MigrationCopy.text("tui.migration.hint")} />
    </box>
  )
}

function Report(props: { flow: MigrationFlow.Flow; report: KiloMigrationRpc.Report }) {
  const theme = useTheme()
  return (
    <box flexDirection="column" gap={1}>
      <text attributes={TextAttributes.BOLD} fg={theme.text.feedback.success.base}>
        {MigrationCopy.text("migration.done")}
      </text>
      <box flexDirection="column">
        <For each={reportLines(props.report)}>
          {(line) => (
            <text fg={theme.text.muted} wrapMode="word">
              {line}
            </text>
          )}
        </For>
      </box>
      <Choices
        options={[{ label: MigrationCopy.text("tui.migration.continue"), run: props.flow.finish }]}
        hint={MigrationCopy.text("tui.migration.hint.continue")}
      />
    </box>
  )
}

function Warning(props: { text: string }) {
  const theme = useTheme()
  return (
    <text fg={theme.text.feedback.warning.base} wrapMode="word">
      {`▲ ${props.text}`}
    </text>
  )
}

const ask = (phase: MigrationFlow.Phase) => (phase.kind === "ask" ? phase : undefined)
const running = (phase: MigrationFlow.Phase) => (phase.kind === "running" ? phase : undefined)
const failed = (phase: MigrationFlow.Phase) => (phase.kind === "failed" ? phase : undefined)
const done = (phase: MigrationFlow.Phase) => (phase.kind === "done" ? phase : undefined)

const DAY = 86_400_000

function question(phase: Extract<MigrationFlow.Phase, { kind: "ask" }>) {
  if (phase.step === "sessions") return MigrationCopy.text("cli.migrate.ask.sessions")
  if (phase.step === "backup")
    return MigrationCopy.text("cli.migrate.ask.backup", {
      size: MigrationCopy.size(phase.inventory.backup.bytes),
      free: MigrationCopy.size(phase.inventory.freeBytes),
    })
  return MigrationCopy.text("cli.migrate.ask.ready")
}

function options(
  phase: Extract<MigrationFlow.Phase, { kind: "ask" }>,
  flow: MigrationFlow.Flow,
  onQuit: () => void,
): Option[] {
  if (phase.step === "sessions") {
    const since = (days: number) => ({ kind: "since", since: new Date(Date.now() - days * DAY).toISOString() }) as const
    const none = { sessions: phase.inventory.sessions.count, worktrees: phase.inventory.agentManager?.worktrees ?? 0 }
    return [
      {
        label: MigrationCopy.text("cli.migrate.ask.sessions.all", { count: phase.inventory.sessions.count }),
        run: () => flow.answer({ sessions: { kind: "all" }, left: { sessions: 0, worktrees: 0 } }),
      },
      {
        label: MigrationCopy.text("cli.migrate.ask.sessions.twoWeeks", { count: phase.counts.twoWeeks }),
        run: () => flow.answer({ sessions: since(14), left: phase.left.twoWeeks }),
      },
      {
        label: MigrationCopy.text("cli.migrate.ask.sessions.month", { count: phase.counts.month }),
        run: () => flow.answer({ sessions: since(30), left: phase.left.month }),
      },
      {
        label: MigrationCopy.text("cli.migrate.ask.sessions.none"),
        run: () => flow.answer({ sessions: { kind: "none" }, left: none }),
      },
    ]
  }
  if (phase.step === "backup")
    return [
      { label: MigrationCopy.text("tui.migration.backup.yes"), run: () => flow.answer({ backup: true }) },
      { label: MigrationCopy.text("tui.migration.backup.no"), run: () => flow.answer({ backup: false }) },
    ]
  return [
    { label: MigrationCopy.text("tui.migration.start"), run: () => void flow.start() },
    { label: MigrationCopy.text("tui.migration.notReady"), run: onQuit },
  ]
}

/** The warnings of the ready question, as on every welcome screen. */
export function warnings(answers: MigrationFlow.Answers) {
  const left = answers.left ?? { sessions: 0, worktrees: 0 }
  return [
    ...(left.sessions > 0
      ? [MigrationCopy.text(answers.backup ? "migration.warning.leftInBackup" : "migration.warning.leftLost")]
      : []),
    ...(left.worktrees > 0 ? [MigrationCopy.text("migration.warning.worktrees", { count: left.worktrees })] : []),
    ...(answers.backup ? [] : [MigrationCopy.text("migration.warning.noBackup")]),
    MigrationCopy.text("migration.warning.update"),
    MigrationCopy.text("migration.warning.clients"),
  ]
}

const steps: Partial<Record<KiloMigrationRpc.State, MigrationCopy.Key>> = {
  backing_up: "migration.step.backing_up",
  restarting: "migration.step.restarting",
  converting: "migration.step.converting",
  cleaning: "migration.step.cleaning",
}

function stepLabel(state: KiloMigrationRpc.State) {
  const key = steps[state]
  return key ? MigrationCopy.text(key) : state
}

/** The progress line of a running move. */
export function progressLine(status: KiloMigrationRpc.Status) {
  const label = stepLabel(status.state)
  const current = status.progress
  if (!current) return MigrationCopy.text("cli.migrate.progress.step", { step: label })
  if (current.unit === "sessions")
    return MigrationCopy.text("cli.migrate.progress.sessions", {
      step: label,
      done: current.done,
      total: current.total,
    })
  return MigrationCopy.text("cli.migrate.progress.bytes", {
    step: label,
    percent: current.total === 0 ? 100 : Math.floor((current.done / current.total) * 100),
    done: MigrationCopy.size(current.done),
    total: MigrationCopy.size(current.total),
  })
}

/** The report, line by line: sessions, items by result, the backup and the restore steps. */
export function reportLines(report: KiloMigrationRpc.Report) {
  const sessions = report.sessions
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
    return ids.length > 0 ? [MigrationCopy.text(key, { items: ids.join(", ") })] : []
  })
  const backup = report.backup
  return [
    MigrationCopy.text("migration.report.sessions", {
      moved: sessions.moved,
      left: sessions.left,
      skipped: sessions.skipped.length,
    }),
    ...sessions.skipped.map(
      (skipped) =>
        `  ${MigrationCopy.text("migration.report.skipped", { session: skipped.title ?? skipped.sessionID, reason: skipped.reason })}`,
    ),
    ...items,
    ...(report.worktrees?.length ? [MigrationCopy.text("migration.report.worktrees")] : []),
    ...(report.worktrees ?? []).map(
      (worktree) =>
        `  ${MigrationCopy.text("migration.report.worktree", {
          name: worktree.branch ?? path.basename(worktree.path),
          path: worktree.path,
          count: worktree.sessions,
        })}`,
    ),
    ...(backup?.aside ?? []).map((aside) => MigrationCopy.text("migration.report.backupAside", { path: aside })),
    ...(backup?.declined ? [MigrationCopy.text("migration.report.backupDeclined")] : []),
    backup?.state === "passed"
      ? MigrationCopy.text("migration.report.backup", {
          path: backup.path,
          size: MigrationCopy.size(backup.bytes ?? 0),
        })
      : MigrationCopy.text("migration.report.noBackup"),
    ...(backup?.state === "passed" && backup.outdated ? [MigrationCopy.text("migration.report.backupOutdated")] : []),
    ...(backup?.state === "passed" ? [restore(backup)] : []),
  ]
}

/** What a failed backup check found, in the user's words. */
export function checkLines(check: KiloMigrationRpc.BackupCheck | undefined) {
  if (!check) return []
  if (check.case === "wrong")
    return [
      MigrationCopy.text("migration.backup.wrong", { path: check.path, found: check.found ?? "", expected: check.expected ?? "" }),
    ]
  if (check.case === "damaged")
    return [
      MigrationCopy.text("migration.backup.damaged", { path: check.path }),
      MigrationCopy.text("migration.backup.files", { files: (check.files ?? []).join(", ") }),
    ]
  return [
    MigrationCopy.text("migration.backup.outdated", { date: MigrationCopy.day(check.backedUpAt ?? "") }),
    MigrationCopy.text("migration.backup.updated", { count: check.updated ?? 0 }),
    MigrationCopy.text("migration.backup.outdatedWhy"),
  ]
}

/** The restore steps: the backup's README with this machine's paths when the backup passed, else the web page. */
function restore(backup: KiloMigrationRpc.Backup | undefined) {
  if (backup?.state === "passed")
    return MigrationCopy.text("migration.restore.backup", {
      readme: path.join(backup.path, "README.txt"),
      url: MigrationCopy.restoreUrl,
    })
  return MigrationCopy.text("migration.restore.web", { url: MigrationCopy.restoreUrl })
}

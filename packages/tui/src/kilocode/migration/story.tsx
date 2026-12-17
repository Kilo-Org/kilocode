// The storybook story of the TUI's move to Kilo v2: the real welcome screens (./welcome) on a fixture flow, with one
// key per state. Nothing reaches a server.
import type { Plugin } from "@opencode/plugin/tui"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import { createSignal } from "solid-js"
import { StoryFooter } from "../../feature-plugins/system/storybook/footer"
import { MigrationFlow } from "./flow"
import { Welcome } from "./welcome"

const inventory: KiloMigrationRpc.Inventory = {
  state: "pending",
  sessions: {
    count: 254,
    oldest: "2025-03-02T00:00:00.000Z",
    newest: "2026-12-12T00:00:00.000Z",
    bytes: 46.9 * 1024 ** 3,
  },
  items: [],
  backup: { path: "/Users/me/.local/share/kilo-legacy-v1", bytes: 47.1 * 1024 ** 3 },
  freeBytes: 312 * 1024 ** 3,
  agentManager: { worktrees: 3 },
}

const report: KiloMigrationRpc.Report = {
  state: "done",
  completedAt: "2026-12-14T12:01:00.000Z",
  sessions: {
    moved: 253,
    left: 0,
    skipped: [{ sessionID: "ses_1", title: "Refactor the parser", reason: "a part could not be read" }],
  },
  items: [
    { id: "logins", handling: "convert", result: "converted" },
    { id: "prompt-history", handling: "convert", result: "converted" },
    { id: "plans", handling: "carry", result: "carried" },
    { id: "memory", handling: "drop", result: "dropped" },
  ],
  worktrees: [{ project: "/Users/me/work/app", path: "/Users/me/work/app/.kilo/worktrees/parser", branch: "parser", sessions: 2 }],
  backup: { path: "/Users/me/.local/share/kilo-legacy-v1", state: "passed", files: 812, bytes: 12.4 * 1024 ** 3 },
  removed: [],
}

const ask = (step: MigrationFlow.Step, answers: MigrationFlow.Answers): MigrationFlow.Phase => ({
  kind: "ask",
  step,
  inventory,
  counts: { twoWeeks: 31, month: 58 },
  left: { twoWeeks: { sessions: 223, worktrees: 2 }, month: { sessions: 196, worktrees: 1 } },
  answers,
})

const states: Record<string, { label: string; phase: MigrationFlow.Phase; away?: boolean; error?: string }> = {
  "1": { label: "sessions", phase: ask("sessions", {}) },
  "2": { label: "backup", phase: ask("backup", { sessions: { kind: "since", since: "2026-11-30T00:00:00.000Z" } }) },
  "3": {
    label: "ready",
    phase: ask("ready", {
      sessions: { kind: "since", since: "2026-11-30T00:00:00.000Z" },
      left: { sessions: 223, worktrees: 2 },
      backup: true,
    }),
  },
  "4": {
    label: "no backup",
    phase: ask("ready", { sessions: { kind: "none" }, left: { sessions: 254, worktrees: 3 }, backup: false }),
  },
  "5": { label: "another window", phase: { kind: "waiting" } },
  "6": {
    label: "backing up",
    phase: {
      kind: "running",
      status: { state: "backing_up", progress: { unit: "bytes", done: 18 * 1024 ** 3, total: 47 * 1024 ** 3 } },
    },
  },
  "7": { label: "restarting", phase: { kind: "running", status: { state: "restarting" } }, away: true },
  "8": {
    label: "converting",
    phase: { kind: "running", status: { state: "converting", progress: { unit: "sessions", done: 141, total: 254 } } },
  },
  "9": {
    label: "failed",
    phase: {
      kind: "failed",
      status: {
        state: "failed",
        error: { code: "backup_failed", message: "EACCES: permission denied", during: "backing_up", resumable: true },
      },
    },
  },
  "0": { label: "report", phase: { kind: "done", report } },
  r: {
    label: "refused",
    phase: ask("ready", { sessions: { kind: "all" }, backup: true }),
    error: "Quit these programs, which have the Kilo v1 session store open, then try again:\n  Kilo (4211)",
  },
}

function MigrationStory(props: { context: Plugin.Context }) {
  const [key, setKey] = createSignal("1")
  const [message, setMessage] = createSignal<string>()
  const current = () => states[key()]!
  const flow: MigrationFlow.Flow = {
    phase: () => current().phase,
    away: () => current().away ?? false,
    error: () => current().error,
    busy: () => false,
    answer: (value) => setMessage(`answer ${JSON.stringify(value)}`),
    back: () => setMessage("back"),
    start: async () => {
      setMessage("start")
    },
    resume: async () => {
      setMessage("resume")
    },
    finish: () => setMessage("continue to the app"),
  }
  const show = (next: string) => {
    setKey(next)
    setMessage(undefined)
  }
  props.context.keymap.layer(() => ({
    mode: "global",
    commands: [
      ...Object.entries(states).map(([bind, state]) => ({
        bind,
        title: `Show ${state.label}`,
        group: "Storybook",
        run: () => show(bind),
      })),
      {
        bind: "x",
        title: "Back to storybook",
        group: "Storybook",
        run: () => props.context.ui.router.navigate({ type: "plugin", name: "storybook" }),
      },
    ],
  }))
  return (
    <box flexDirection="column" width="100%" height="100%">
      <box flexGrow={1}>
        <Welcome flow={flow} onQuit={() => setMessage("quit Kilo")} />
      </box>
      <StoryFooter
        context={props.context}
        title="storybook / Kilo v2 welcome"
        details={[current().label]}
        message={message()}
        controls={[
          ...Object.entries(states).map(([shortcut, state]) => ({ shortcut, label: state.label })),
          { shortcut: "x", label: "back" },
        ]}
      />
    </box>
  )
}

export const kiloMigrationStory = {
  id: "kilo-migration",
  title: "Kilo v2 welcome",
  render: (context: Plugin.Context) => <MigrationStory context={context} />,
}

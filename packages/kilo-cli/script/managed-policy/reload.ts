import type { ModelStep, PolicyMode } from "@kilocode/kilo-e2e/managed-policy/fixture"
import { footer, hasDollar, relevant } from "./assertions"
import { cleanupFixture, setupFixture } from "./fixture"
import {
  captureShotBestEffort,
  closeDialog,
  enterCommand,
  launchTui,
  openSlashFull,
  reloadPolicy,
  screenBestEffort,
  submit,
  waitFor,
  waitScreen,
  writeTuiLog,
  type Tui,
} from "./tmux"
import type { TuiCaseResult } from "./report"

export type ReloadFixture = {
  stop: () => void
  env: Record<string, string>
  workspace: string
  browserLog: string
  setPolicy: (policy: PolicyMode) => number
  setScript: (script: ModelStep[]) => void
  policyFetches: () => number[]
  toolResults: () => string[]
}

export type ReloadRuntime = {
  setup?: (input: Parameters<typeof setupFixture>[0]) => Promise<{ root: string; fixture: ReloadFixture }>
  cleanup?: (ctx: { root: string; fixture: { stop: () => void } } | undefined) => void
  launch?: (fx: ReloadFixture) => Promise<Tui>
  reloadPolicy?: (tui: Tui, fx: ReloadFixture, revision: number) => Promise<void>
  timeouts?: Partial<{ wait: number; prompt: number; turn: number }>
}

function recordCase(cases: TuiCaseResult[], item: TuiCaseResult) {
  cases.push(item)
  console.log(`[policy-tui] ${item.id}: ${item.result}${item.error ? ` — ${item.error.split("\n").at(0)}` : ""}`)
}

function policy(configuration?: Record<string, true>, tools?: Record<string, unknown>, extra?: Record<string, unknown>): PolicyMode {
  return {
    kind: "document",
    layers: [{ schema_version: 2, ...(tools ? { tools } : {}), ...(extra ?? {}) }],
    ...(configuration ? { configuration } : {}),
    maxAgeSeconds: 300,
  }
}

export async function runReloadCase(
  entry: { id: string; title: string },
  cases: TuiCaseResult[],
  runtime: ReloadRuntime = {},
) {
  const setup = runtime.setup ?? setupFixture
  const cleanup = runtime.cleanup ?? cleanupFixture
  const launch = runtime.launch ?? launchTui
  const reload = runtime.reloadPolicy ?? reloadPolicy
  const timeouts = {
    wait: runtime.timeouts?.wait ?? 10000,
    prompt: runtime.timeouts?.prompt ?? 30000,
    turn: runtime.timeouts?.turn ?? 40000,
  }
  let ctx: { root: string; fixture: ReloadFixture } | undefined
  let tui: Tui | undefined
  const id = entry.id
  const shots: string[] = []
  const observed: string[] = []
  const safeShoot = async (name: string) => {
    const shot = await captureShotBestEffort(tui, name)
    if (shot) shots.push(shot)
  }
  const expectDollars = async (visible: boolean, label: string) => {
    const line = await waitFor(
      () => footer(tui!.raw()),
      (value) => hasDollar(value) === visible,
      15000,
      label,
    )
    return line
  }
  try {
    ctx = await setup({
      options: { byok: id === "RL-01-reload-policy-ui" },
      policy: policy(),
    })
    const fx = ctx.fixture
    tui = await launch(fx)
    const prompt = `E2E ${id}: reload probe`
    fx.setScript([
      { kind: "tool", tool: "read", args: { filePath: "$WS/src/allowed.txt" } },
      { kind: "text", text: `Finished ${id}.`, usage: { input: 2_000_000, output: 1_500_000 } },
    ])

    if (id === "RL-01-reload-policy-ui") {
      const before = await openSlashFull(tui, "/connect", /Connect an integration|Connect a provider/i, "provider dialog")
      observed.push(before.slice(0, 1200))
      await safeShoot(`${id}-before`)
      await closeDialog(tui)
      const revision = fx.setPolicy(policy({ disable_client_byok: true }))
      await reload(tui, fx, revision)
      const after = await openSlashFull(tui, "/connect", /Connect an integration|Connect a provider/i, "provider dialog after reload")
      observed.push(after.slice(0, 1200))
      await safeShoot(`${id}-after`)
      await closeDialog(tui)
      if (!/Your organization restricts local inference credentials/i.test(after)) {
        throw new Error(`Expected BYOK restriction notice after reload; text:\n${after.slice(-1200)}`)
      }
    } else if (id === "RL-02-reload-dollars") {
      await submit(tui, prompt)
      await waitScreen(tui, new RegExp(`Finished ${id}\\.`), timeouts.turn, "dollar probe turn", (text) =>
        relevant(text, prompt),
      )
      observed.push(`before: ${await expectDollars(true, "session cost before reload")}`)
      await safeShoot(`${id}-before`)
      const hidden = fx.setPolicy(policy({ hide_session_dollar_values: true }))
      await reload(tui, fx, hidden)
      observed.push(`hidden: ${await expectDollars(false, "session cost hidden after reload")}`)
      await safeShoot(`${id}-hidden`)
      const restored = fx.setPolicy(policy())
      await reload(tui, fx, restored)
      observed.push(`restored: ${await expectDollars(true, "session cost restored after reload")}`)
      await safeShoot(`${id}-restored`)
    } else if (id === "RL-03-policy-revision-mid-prompt") {
      const ask = fx.setPolicy(policy(undefined, { read: "ask" }))
      await reload(tui, fx, ask)
      await submit(tui, prompt)
      await waitScreen(tui, /Permission required/i, timeouts.prompt, "permission prompt", (text) =>
        relevant(text, prompt),
      )
      await safeShoot(`${id}-prompt`)
      const revised = fx.setPolicy(policy(undefined, { read: "allow" }))
      tui.enter()
      const final = await waitScreen(
        tui,
        new RegExp(`Finished ${id}\\.`),
        timeouts.prompt,
        "revision probe completion",
        (text) => relevant(text, prompt),
      )
      observed.push(final.slice(0, 1400))
      if (!fx.policyFetches().includes(revised)) {
        throw new Error(
          `Approval did not revalidate policy to revision ${revised}; fetches=${JSON.stringify(fx.policyFetches())}`,
        )
      }
      const changed = /Organization permission policy changed before execution/i
      if (!changed.test(final) && !changed.test(fx.toolResults().join("\n"))) {
        throw new Error(`Expected changed-policy refusal; text:\n${final.slice(-1200)}`)
      }
      observed.push("policy revision changed while approval was pending; stale approval was refused")
      await safeShoot(`${id}-result`)
    } else if (id === "RL-04-reload-unrestricted") {
      const revocation = /Your organization does not allow unrestricted mode\./i
      const revoked = fx.setPolicy(policy(undefined, undefined, { unrestricted_mode: "deny" }))
      await reload(tui, fx, revoked)
      await enterCommand(tui, "/auto-approve")
      const restricted = await waitFor(
        () => tui!.screen(),
        (text) => revocation.test(text),
        timeouts.wait,
        "unrestricted auto-approve restriction",
      )
      observed.push(restricted.slice(0, 1200))
      await safeShoot(`${id}-restricted`)
      await closeDialog(tui)
      const restored = fx.setPolicy(policy())
      await reload(tui, fx, restored)
      await enterCommand(tui, "/auto-approve")
      const allowed = /Auto-approve enabled\. Permission requests are approved automatically\./i
      const after = await waitFor(
        () => tui!.screen(),
        (text) => allowed.test(text) && !revocation.test(text),
        timeouts.wait,
        "restored auto-approve surface without restriction",
      )
      observed.push(`restored: ${after.slice(0, 800)}`)
      await safeShoot(`${id}-restored`)
    } else {
      throw new Error(`Unknown reload probe: ${id}`)
    }

    recordCase(cases, {
      id,
      title: entry.title,
      group: "RELOAD",
      result: "passed",
      attribution: "reload",
      screenshots: shots,
      observed: observed.join("\n").slice(0, 2600),
    })
  } catch (error) {
    await safeShoot(`${id}-failed`)
    const screen = screenBestEffort(tui)
    writeTuiLog(tui, `${id}-failed`, screen)
    recordCase(cases, {
      id,
      title: entry.title,
      group: "RELOAD",
      result: "failed",
      attribution: "reload",
      screenshots: shots,
      observed: `${observed.join("\n")}\n${screen.slice(-1200)}`.slice(0, 2600),
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    })
  } finally {
    try {
      await tui?.stop()
    } catch {
      // TUI cleanup is best effort
    }
    cleanup(ctx)
  }
}

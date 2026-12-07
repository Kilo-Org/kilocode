import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import { TIERS } from "@/kilocode/gateway/limits"
import type { Breaker, Downgrade, TierName, Window } from "@/kilocode/gateway/types"

type Deps = { dir?: string; user?: string; now?: () => number; out?: (line: string) => void }

function sink(args: { out?: (line: string) => void }) {
  return args.out ?? ((line: string) => process.stdout.write(line + "\n"))
}

function fail(out: (line: string) => void, message: string): void {
  out(`${UI.Style.TEXT_DANGER}${message}${UI.Style.TEXT_NORMAL}`)
  process.exitCode = 1
}

async function dataPath() {
  return (await import("@opencode-ai/core/global")).Global.Path.data
}

async function gatewayDir(dir?: string) {
  return dir ?? path.join(await dataPath(), "gateway")
}

async function center(args: Deps) {
  const { open } = await import("@/kilocode/gateway/center")
  return open({ dir: await gatewayDir(args.dir), user: args.user, now: args.now })
}

function tierName(raw?: string): TierName | null {
  const value = (raw ?? "").trim()
  return value in TIERS ? (value as TierName) : null
}

function span(ms: number): string {
  if (ms % 86_400_000 == 0) return `${ms / 86_400_000}d`
  if (ms % 3_600_000 == 0) return `${ms / 3_600_000}h`
  if (ms % 60_000 == 0) return `${ms / 60_000}m`
  return `${Math.round(ms / 1000)}s`
}

function windowText(win: Window): string {
  return `${win.max}/${span(win.spanMs)}`
}

export function renderStatus(input: { breakers: Breaker[]; downgraded: Downgrade[] }): string {
  const lines: string[] = []
  lines.push(`${UI.Style.TEXT_HIGHLIGHT_BOLD}Routing tiers${UI.Style.TEXT_NORMAL}`)
  for (const name of Object.keys(TIERS) as TierName[]) {
    const tier = TIERS[name]
    const windows = tier.windows.length == 0 ? "unlimited" : tier.windows.map(windowText).join(", ")
    const cool = tier.cooldownMs != null ? `  ${UI.Style.TEXT_DIM}cooldown ${span(tier.cooldownMs)}${UI.Style.TEXT_NORMAL}` : ""
    const budget = tier.budget != null ? `  ${UI.Style.TEXT_DIM}${tier.budget.maxMs / 1000}s/${tier.budget.maxSteps} steps${UI.Style.TEXT_NORMAL}` : ""
    const free = tier.free ? `${UI.Style.TEXT_SUCCESS}free${UI.Style.TEXT_NORMAL}` : `${UI.Style.TEXT_WARNING}paid${UI.Style.TEXT_NORMAL}`
    lines.push(` ${UI.Style.TEXT_INFO_BOLD}${name}${UI.Style.TEXT_NORMAL} ${free}  ${windows}${cool}${budget}`)
  }
  lines.push("")
  lines.push(`${UI.Style.TEXT_HIGHLIGHT_BOLD}Circuit breakers${UI.Style.TEXT_NORMAL}`)
  if (input.breakers.length == 0) {
    lines.push(` ${UI.Style.TEXT_DIM}no providers tracked yet${UI.Style.TEXT_NORMAL}`)
  } else {
    for (const item of input.breakers) {
      lines.push(` ${item.provider}  failures ${item.failures}  openedAt ${item.openedAt || "-"}${item.lastError ? `  ${UI.Style.TEXT_DIM}${item.lastError}${UI.Style.TEXT_NORMAL}` : ""}`)
    }
  }
  lines.push("")
  lines.push(`${UI.Style.TEXT_HIGHLIGHT_BOLD}Silent downgrades${UI.Style.TEXT_NORMAL}`)
  if (input.downgraded.length == 0) {
    lines.push(` ${UI.Style.TEXT_DIM}no downgraded models${UI.Style.TEXT_NORMAL}`)
  } else {
    for (const item of input.downgraded) {
      lines.push(` ${UI.Style.TEXT_DANGER}${item.model}${UI.Style.TEXT_NORMAL}  expected ${item.expect} got ${item.got}  (${item.strikes} strikes)`)
    }
  }
  return lines.join("\n")
}

export async function handleStatus(args: Deps & { json?: boolean }) {
  const out = sink(args)
  const gw = await center(args)
  const breakers = await gw.breakers()
  const downgraded = await gw.downgraded()
  if (args.json) {
    out(JSON.stringify({ tiers: TIERS, breakers, downgraded }, null, 2))
    return
  }
  out(renderStatus({ breakers, downgraded }))
}

export async function handleAllow(args: Deps & { tier?: string; key?: string; json?: boolean }) {
  const out = sink(args)
  const name = tierName(args.tier)
  if (name == null) return fail(out, `tier must be one of ${Object.keys(TIERS).join(", ")}`)
  const key = (args.key ?? "").trim()
  if (key.length == 0) return fail(out, "key is required")
  const gw = await center(args)
  const result = await gw.verdict(name, key)
  if (args.json) {
    out(JSON.stringify({ tier: name, key, ...result }, null, 2))
    return
  }
  if (result.allowed) {
    const left = Number.isFinite(result.remaining) ? `  remaining ${result.remaining}` : "  unlimited"
    out(`${UI.Style.TEXT_SUCCESS_BOLD}allowed${UI.Style.TEXT_NORMAL}  ${name}${left}`)
    return
  }
  out(`${UI.Style.TEXT_WARNING}blocked${UI.Style.TEXT_NORMAL}  ${name}  ${result.reason}  retry in ${span(result.retryAfterMs)}`)
}

export async function handleCanary(args: Deps & { model?: string; expect?: string; got?: string; json?: boolean }) {
  const out = sink(args)
  const model = (args.model ?? "").trim()
  const expect = (args.expect ?? "").trim()
  const got = (args.got ?? "").trim()
  if (model.length == 0 || expect.length == 0 || got.length == 0) return fail(out, "model, expect, and got are required")
  const gw = await center(args)
  const record = await gw.note({ model, expect, got, at: gw.now() })
  if (args.json) {
    out(JSON.stringify(record, null, 2))
    return
  }
  if (record.active) {
    out(`${UI.Style.TEXT_DANGER_BOLD}✗ Downgrade detected: ${model}${UI.Style.TEXT_NORMAL}  expected ${expect} got ${got} (${record.strikes} strikes)`)
    return
  }
  if (record.strikes == 0) {
    out(`${UI.Style.TEXT_SUCCESS}✓ canary ok: ${model}${UI.Style.TEXT_NORMAL}`)
    return
  }
  out(`${UI.Style.TEXT_WARNING}canary mismatch ${model} (${record.strikes} strike)${UI.Style.TEXT_NORMAL}  expected ${expect} got ${got}`)
}

export async function handleProvider(args: Deps & { provider?: string; ok?: boolean; error?: string; json?: boolean }) {
  const out = sink(args)
  const provider = (args.provider ?? "").trim()
  if (provider.length == 0) return fail(out, "provider is required")
  const gw = await center(args)
  if (args.ok) await gw.succeed(provider)
  else await gw.fail(provider, args.error)
  const breaker = await gw.breaker(provider)
  if (args.json) {
    out(JSON.stringify(breaker, null, 2))
    return
  }
  const verb = args.ok ? `${UI.Style.TEXT_SUCCESS}✓ healthy${UI.Style.TEXT_NORMAL}` : `${UI.Style.TEXT_DANGER}✗ failure${UI.Style.TEXT_NORMAL}`
  out(`${verb} ${provider}  failures ${breaker.failures}`)
}

export async function handleReset(args: Deps & { json?: boolean }) {
  const out = sink(args)
  const gw = await center(args)
  await gw.reset()
  if (args.json) {
    out(JSON.stringify({ ok: true }, null, 2))
    return
  }
  out(`${UI.Style.TEXT_SUCCESS}✓ gateway state cleared${UI.Style.TEXT_NORMAL}`)
}

const jsonOpt = { describe: "output as JSON", type: "boolean" as const, default: false }
const userOpt = { describe: "user id (defaults to local)", type: "string" as const }

export const GatewayCommand = cmd({
  command: "gateway",
  describe: "Kilo Gateway: routing tiers, rate limits, circuit breakers, and downgrade detection",
  builder: (yargs: Argv) =>
    yargs
      .option("json", jsonOpt)
      .option("user", userOpt)
      .command(
        "status",
        "show routing tiers, circuit breakers, and downgraded models",
        (y: Argv) => y.option("json", jsonOpt).option("user", userOpt),
        async (args) => handleStatus({ json: args.json, user: args.user }),
      )
      .command(
        "allow <tier> <key>",
        "dry-run whether a request fits a tier's quota",
        (y: Argv) =>
          y
            .positional("tier", { describe: "routing tier", type: "string" })
            .positional("key", { describe: "rate-limit key (ip+fingerprint or session)", type: "string" })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) => handleAllow({ tier: args.tier, key: args.key, json: args.json, user: args.user }),
      )
      .command(
        "canary <model> <expect> <got>",
        "record a canary probe to detect silent model downgrades",
        (y: Argv) =>
          y
            .positional("model", { describe: "model id", type: "string" })
            .positional("expect", { describe: "expected signature", type: "string" })
            .positional("got", { describe: "measured signature", type: "string" })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) =>
          handleCanary({ model: args.model, expect: args.expect, got: args.got, json: args.json, user: args.user }),
      )
      .command(
        "provider <provider>",
        "record a provider success or failure for the circuit breaker",
        (y: Argv) =>
          y
            .positional("provider", { describe: "provider id", type: "string" })
            .option("ok", { describe: "record a success", type: "boolean", default: false })
            .option("error", { describe: "error message for a failure", type: "string" })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) =>
          handleProvider({ provider: args.provider, ok: args.ok, error: args.error, json: args.json, user: args.user }),
      )
      .command(
        "reset",
        "clear all gateway state",
        (y: Argv) => y.option("json", jsonOpt).option("user", userOpt),
        async (args) => handleReset({ json: args.json, user: args.user }),
      ),
  handler: async (args) => {
    await handleStatus({ json: args.json, user: args.user })
  },
})

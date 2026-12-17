import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import { fmt } from "@/kilocode/quest/credits"
import type { PromoDef } from "@/kilocode/quest/types"

const WHY: Record<string, string> = {
  invalid: "unknown promo code",
  expired: "promo code is outside its validity window",
  limit: "promo code redemption limit reached",
  dupe: "promo code already redeemed by this account",
}

export async function handle(args: {
  code?: string
  catalog?: Record<string, PromoDef>
  json?: boolean
  dir?: string
  user?: string
  now?: () => number
  out?: (line: string) => void
}) {
  const out = args.out ?? ((line: string) => process.stdout.write(line + "\n"))
  const code = (args.code ?? "").trim()
  const dir = args.dir ?? path.join((await import("@opencode-ai/core/global")).Global.Path.data, "quest")
  const catalog =
    args.catalog ??
    await (async () => {
      const file = path.join(dir, "promo.json")
      const loaded = await Bun.file(file)
        .json()
        .catch(() => undefined)
      return loaded as Record<string, PromoDef> | undefined
    })()
  if (catalog == null) {
    out(`${UI.Style.TEXT_DANGER}no promo catalog at quest/promo.json — ask an admin to publish codes there${UI.Style.TEXT_NORMAL}`)
    process.exitCode = 1
    return
  }
  const def = catalog[code]
  if (def == null) {
    out(`${UI.Style.TEXT_DANGER}${WHY.invalid}${UI.Style.TEXT_NORMAL}`)
    process.exitCode = 1
    return
  }
  const { open } = await import("@/kilocode/quest/center")
  const center = await open({ dir, user: args.user, now: args.now })
  const result = await center.credits.redeem(code, def)
  if (!result.ok) {
    out(`${UI.Style.TEXT_DANGER}${WHY[result.why]}${UI.Style.TEXT_NORMAL}`)
    process.exitCode = 1
    return
  }
  const status = await center.credits.status()
  if (args.json) {
    out(JSON.stringify({ ok: true, code, cents: result.cents, balanceCents: status.balance }, null, 2))
    return
  }
  out(`${UI.Style.TEXT_SUCCESS_BOLD}✓ Promo ${code} redeemed${UI.Style.TEXT_NORMAL}  +${fmt(result.cents)}`)
  out(`${UI.Style.TEXT_DIM}balance: ${fmt(status.balance)}${UI.Style.TEXT_NORMAL}`)
}

export const PromoCommand = cmd({
  command: "promo <code>",
  describe: "redeem a Kilo promo code for event credits",
  builder: (yargs: Argv) =>
    yargs
      .positional("code", { describe: "promo code, e.g. WINTER-KILO", type: "string" })
      .option("json", { describe: "output as JSON", type: "boolean", default: false })
      .option("user", { describe: "user id (defaults to local)", type: "string" }),
  handler: async (args) => {
    await handle({ code: args.code, json: args.json, user: args.user })
  },
})

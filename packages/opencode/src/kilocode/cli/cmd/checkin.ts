import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import { CHECKIN_CAP_CENTS, CHECKIN_CENTS, STARTER_CENTS, fmt } from "@/kilocode/quest/credits"

export async function handle(args: {
  json?: boolean
  dir?: string
  user?: string
  now?: () => number
  out?: (line: string) => void
}) {
  const out = args.out ?? ((line: string) => process.stdout.write(line + "\n"))
  const dir = args.dir ?? path.join((await import("@opencode-ai/core/global")).Global.Path.data, "quest")
  const { open } = await import("@/kilocode/quest/center")
  const center = await open({ dir, user: args.user, now: args.now })
  const starter = await center.credits.grantStarter()
  const checkin = await center.credits.checkin()
  // Feed the quest engine so daily hidden missions (Midnight Hacker, Early
  // Bird, ...) evaluate the check-in event.
  const { completed } = await center.record({ type: "CHECKIN", at: center.now() })
  const status = await center.credits.status()
  if (args.json) {
    out(
      JSON.stringify(
        {
          duplicate: checkin.duplicate,
          cents: checkin.cents,
          streak: checkin.streak,
          passGranted: checkin.passGranted,
          starterGranted: starter.granted,
          balanceCents: status.balance,
          checkinPoolCents: status.checkinPool,
          pass: status.pass,
          completed: completed.map((item) => item.def.id),
        },
        null,
        2,
      ),
    )
    return
  }
  if (!starter.granted) {
    out(`${UI.Style.TEXT_DIM}starter credit already claimed${UI.Style.TEXT_NORMAL}`)
  } else {
    out(`${UI.Style.TEXT_SUCCESS_BOLD}✓ Starter credit ${fmt(STARTER_CENTS)} granted${UI.Style.TEXT_NORMAL}`)
  }
  if (checkin.duplicate) {
    out(`${UI.Style.TEXT_WARNING}already checked in today — streak ${checkin.streak}${UI.Style.TEXT_NORMAL}`)
  } else {
    out(
      `${UI.Style.TEXT_SUCCESS_BOLD}✓ Checked in${UI.Style.TEXT_NORMAL}` +
        `  +${fmt(checkin.cents)}  streak ${UI.Style.TEXT_HIGHLIGHT_BOLD}${checkin.streak}${UI.Style.TEXT_NORMAL}` +
        `  (daily ${fmt(CHECKIN_CENTS)}, pool cap ${fmt(CHECKIN_CAP_CENTS)})`,
    )
  }
  if (checkin.passGranted) {
    out(`${UI.Style.TEXT_HIGHLIGHT_BOLD}★ 7-day streak: Kilo-Pro 60min pass granted${UI.Style.TEXT_NORMAL}`)
  }
  if (status.pass) {
    out(`${UI.Style.TEXT_INFO}Kilo-Pro pass active for ${status.pass.minutes}min${UI.Style.TEXT_NORMAL}`)
  }
  for (const item of completed) {
    out(
      `${UI.Style.TEXT_SUCCESS_BOLD}✓ Quest complete: ${item.def.title}${UI.Style.TEXT_NORMAL}` +
        `  ${UI.Style.TEXT_WARNING}+$${(item.def.reward.cents / 100).toFixed(2)} + ${item.def.reward.xp} XP${UI.Style.TEXT_NORMAL}`,
    )
  }
  out(`${UI.Style.TEXT_DIM}balance: ${fmt(status.balance)}${UI.Style.TEXT_NORMAL}`)
}

export const CheckinCommand = cmd({
  command: "checkin",
  describe: "claim the daily Kilo check-in reward and starter credit",
  builder: (yargs: Argv) =>
    yargs
      .option("json", { describe: "output as JSON", type: "boolean", default: false })
      .option("user", { describe: "user id (defaults to local)", type: "string" }),
  handler: async (args) => {
    await handle({ json: args.json, user: args.user })
  },
})

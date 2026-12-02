import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import { fmt } from "@/kilocode/quest/credits"
import { monthKey } from "@/kilocode/quest/kst"

const MEDAL = ["🥇", "🥈", "🥉"]

export function render(
  rows: { rank: number; user: string; xp: number; cents?: number; badge?: string }[],
  mine?: string,
): string {
  const lines: string[] = []
  for (const row of rows) {
    const medal = MEDAL[row.rank - 1] ?? `${String(row.rank).padStart(2)}.`
    const tag = row.user == mine ? UI.Style.TEXT_HIGHLIGHT_BOLD : ""
    const prize = row.cents ? ` ${UI.Style.TEXT_WARNING}${fmt(row.cents)}${UI.Style.TEXT_NORMAL}` : ""
    const badge = row.badge ? ` ${UI.Style.TEXT_DIM}(${row.badge})${UI.Style.TEXT_NORMAL}` : ""
    lines.push(`${medal}  ${tag}${row.user.padEnd(20)}${UI.Style.TEXT_NORMAL}${row.xp} xp${prize}${badge}`)
  }
  return lines.join("\n")
}

export async function handle(args: {
  month?: string
  mine?: boolean
  json?: boolean
  dir?: string
  user?: string
  now?: () => number
  out?: (line: string) => void
}) {
  const out = args.out ?? ((line: string) => process.stdout.write(line + "\n"))
  const dir = args.dir ?? path.join((await import("@opencode-ai/core/global")).Global.Path.data, "quest")
  const user = args.user ?? "local"
  const { open } = await import("@/kilocode/quest/center")
  const center = await open({ dir, user, now: args.now })
  const month = args.month ?? monthKey(center.now())
  const standings = await center.ranking.standings(month)
  const settled = await center.ranking.settledRows(month)
  const paid = new Map(settled?.map((row) => [row.user, row]) ?? [])
  const mineRow = standings.find((row) => row.user == user)

  if (args.json) {
    out(
      JSON.stringify(
        {
          month,
          user,
          rank: mineRow?.rank ?? null,
          xp: mineRow?.xp ?? 0,
          settled: settled != null,
          entries: standings.map((row) => ({
            rank: row.rank,
            user: row.user,
            xp: row.xp,
            cents: paid.get(row.user)?.cents,
            badge: paid.get(row.user)?.badge,
          })),
        },
        null,
        2,
      ),
    )
    return
  }
  const settledNote = settled != null ? `  ${UI.Style.TEXT_SUCCESS}settled${UI.Style.TEXT_NORMAL}` : ""
  out(`${UI.Style.TEXT_HIGHLIGHT_BOLD}Kilo Monthly Top 100${UI.Style.TEXT_NORMAL}  ${month}${settledNote}`)
  if (standings.length == 0) {
    out(`${UI.Style.TEXT_DIM}no XP earned yet this month — complete quests with \`kilo quest\`${UI.Style.TEXT_NORMAL}`)
    return
  }
  out(
    render(
      standings.map((row) => ({
        rank: row.rank,
        user: row.user,
        xp: row.xp,
        cents: paid.get(row.user)?.cents,
        badge: paid.get(row.user)?.badge,
      })),
      user,
    ),
  )
  if (args.mine) {
    if (mineRow == null) out(`\n${UI.Style.TEXT_DIM}you are unranked this month${UI.Style.TEXT_NORMAL}`)
    else out(`\nyou: #${mineRow.rank} with ${mineRow.xp} xp`)
  }
}

export const RankCommand = cmd({
  command: "rank",
  describe: "Kilo monthly Top 100 quest ranking",
  builder: (yargs: Argv) =>
    yargs
      .option("month", { describe: "month key YYYY-MM (defaults to current KST month)", type: "string" })
      .option("mine", { describe: "highlight your own row", type: "boolean", default: false })
      .option("json", { describe: "output as JSON", type: "boolean", default: false })
      .option("user", { describe: "user id (defaults to local)", type: "string" }),
  handler: async (args) => {
    await handle({ month: args.month, mine: args.mine, json: args.json, user: args.user })
  },
})

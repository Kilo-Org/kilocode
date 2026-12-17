import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import type { Row } from "@/kilocode/quest/types"

type Deps = {
  dir?: string
  user?: string
  now?: () => number
  out?: (line: string) => void
}

function bar(count: number, goal: number, width = 12): string {
  const fill = goal > 0 ? Math.min(width, Math.round((count / goal) * width)) : 0
  return `${"█".repeat(fill)}${"░".repeat(width - fill)}`
}

function reward(def: { reward: { cents: number; xp: number; badge?: string } }): string {
  const parts = [`$${(def.reward.cents / 100).toFixed(2)}`, `${def.reward.xp} XP`]
  if (def.reward.badge) parts.push(`badge:${def.reward.badge}`)
  return parts.join(" + ")
}

const GROUP_LABEL: Record<string, string> = {
  ecosystem: "Ecosystem",
  cli: "Terminal",
  ui: "UI & Vision",
  backend: "Backend & DB",
  bots: "Kilobots & MCP",
  monthly: "Monthly Rotation",
  hidden: "Daily Hidden Mission",
}

export function render(rows: Row[]): string {
  const lines: string[] = []
  let group = ""
  for (const row of rows) {
    if (row.def.group != group) {
      group = row.def.group
      lines.push("")
      lines.push(`${UI.Style.TEXT_INFO_BOLD}${GROUP_LABEL[group] ?? group}${UI.Style.TEXT_NORMAL}`)
    }
    const head = row.done
      ? `${UI.Style.TEXT_SUCCESS_BOLD}✓${UI.Style.TEXT_NORMAL}`
      : `${UI.Style.TEXT_DIM}·${UI.Style.TEXT_NORMAL}`
    const name = row.def.group == "hidden" ? `${row.def.title} [???]` : row.def.title
    const gauge = row.done ? "done" : `${bar(row.count, row.goal)} ${row.count}/${row.goal}`
    lines.push(
      ` ${head} ${name.padEnd(28)} ${gauge}  ${UI.Style.TEXT_DIM}${reward(row.def)}${UI.Style.TEXT_NORMAL}`,
    )
    if (row.def.group == "hidden" && !row.done) {
      lines.push(`   ${UI.Style.TEXT_WARNING}hint: ${row.def.hint}${UI.Style.TEXT_NORMAL}`)
    }
  }
  return lines.join("\n")
}

async function snapshot(opts: Deps) {
  const dir = opts.dir ?? path.join((await import("@opencode-ai/core/global")).Global.Path.data, "quest")
  const { open } = await import("@/kilocode/quest/center")
  const center = await open({ dir, user: opts.user, now: opts.now })
  return { center, rows: await center.quest.snapshot() }
}

export async function handle(args: Args) {
  const out = args.out ?? ((line: string) => process.stdout.write(line + "\n"))
  const { center, rows } = await snapshot(args)
  if (args.json) {
    out(
      JSON.stringify(
        {
          status: await center.status(),
          quests: rows.map((row) => ({
            id: row.def.id,
            title: row.def.title,
            group: row.def.group,
            done: row.done,
            count: row.count,
            goal: row.goal,
            reward: row.def.reward,
            hint: row.def.group == "hidden" ? row.def.hint : undefined,
          })),
        },
        null,
        2,
      ),
    )
    return
  }
  const status = await center.status()
  const pass = status.pass ? ` · Kilo-Pro ${status.pass.minutes}m` : ""
  out(
    `${UI.Style.TEXT_HIGHLIGHT_BOLD}Kilo Quest Center${UI.Style.TEXT_NORMAL}  ${status.user}` +
      `  balance ${UI.Style.TEXT_SUCCESS_BOLD}${status.balanceLabel}${UI.Style.TEXT_NORMAL}` +
      `  streak ${status.streak}${status.todayDone ? " ✓today" : ""}${pass}` +
      `  rank ${status.rank == null ? "-" : "#" + status.rank}  quests ${status.doneQuests}/${status.activeQuests}`,
  )
  out(render(rows))
  out(`\n${UI.Style.TEXT_DIM}record events with: kilo quest log <TYPE> --data '{"key":1}'${UI.Style.TEXT_NORMAL}`)
}

interface Args extends Deps {
  json?: boolean
}

export const QuestCommand = cmd({
  command: "quest",
  describe: "Kilo Quest Center: active quests, progress, and event logging",
  builder: (yargs: Argv) =>
    yargs
      .option("json", { describe: "output as JSON", type: "boolean", default: false })
      .option("user", { describe: "user id (defaults to local)", type: "string" })
      .command(
        "log <type>",
        "record a quest event",
        (y2: Argv) =>
          y2
            .positional("type", { describe: "event type, e.g. BUILD_PASSED", type: "string" })
            .option("data", { describe: "event payload as JSON", type: "string", default: "{}" })
            .option("json", { describe: "output as JSON", type: "boolean", default: false })
            .option("user", { describe: "user id (defaults to local)", type: "string" }),
        async (args) => {
          await handleLog({ type: args.type, data: args.data, json: args.json, user: args.user })
        },
      ),
  handler: async (args) => {
    await handle({ json: args.json, user: args.user })
  },
})

export async function handleLog(args: {
  type?: string
  data?: string
  json?: boolean
  dir?: string
  user?: string
  now?: () => number
  out?: (line: string) => void
}) {
  const out = args.out ?? ((line: string) => process.stdout.write(line + "\n"))
  const type = args.type ?? ""
  const known = (await import("@/kilocode/quest/catalog")).Catalog.eventTypes()
  const afters = ["PIPE_ERROR", "PROJECT_CREATED", "ROLLBACK", "DEPS_UPGRADED", "BUILD_FAILED", "TESTS_FAILED"]
  if (!known.includes(type) && !afters.includes(type)) {
    out(`${UI.Style.TEXT_DANGER}unknown event type: ${type}${UI.Style.TEXT_NORMAL}`)
    out(`${UI.Style.TEXT_DIM}known: ${known.join(", ")}${UI.Style.TEXT_NORMAL}`)
    process.exitCode = 1
    return
  }
  let data: Record<string, string | number | boolean> = {}
  if (args.data) {
    try {
      data = JSON.parse(args.data)
    } catch (err) {
      out(`${UI.Style.TEXT_DANGER}--data is not valid JSON: ${String(err)}${UI.Style.TEXT_NORMAL}`)
      process.exitCode = 1
      return
    }
  }
  const dir = args.dir ?? path.join((await import("@opencode-ai/core/global")).Global.Path.data, "quest")
  const { open } = await import("@/kilocode/quest/center")
  const center = await open({ dir, user: args.user, now: args.now })
  const { completed, balance } = await center.record({ type, at: center.now(), data })
  if (args.json) {
    out(
      JSON.stringify(
        {
          completed: completed.map((item) => ({ id: item.def.id, title: item.def.title, reward: item.def.reward })),
          balanceCents: balance,
        },
        null,
        2,
      ),
    )
    return
  }
  if (completed.length == 0) {
    out(`${UI.Style.TEXT_DIM}recorded ${type}. No quest completed yet.${UI.Style.TEXT_NORMAL}`)
    return
  }
  for (const item of completed) {
    out(
      `${UI.Style.TEXT_SUCCESS_BOLD}✓ Quest complete: ${item.def.title}${UI.Style.TEXT_NORMAL}` +
        `  ${UI.Style.TEXT_WARNING}+${reward(item.def)}${UI.Style.TEXT_NORMAL}`,
    )
  }
  out(`${UI.Style.TEXT_DIM}balance: $${(balance / 100).toFixed(2)}${UI.Style.TEXT_NORMAL}`)
}

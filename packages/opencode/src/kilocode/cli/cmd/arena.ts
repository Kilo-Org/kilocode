import path from "path"
import type { Argv } from "yargs"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"
import type { Battle, Mode, RankRow, Side, Winner } from "@/kilocode/arena/types"

const MEDAL = ["🥇", "🥈", "🥉"]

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

async function arenaDir(dir?: string) {
  return dir ?? path.join(await dataPath(), "arena")
}

function modeOf(raw?: string): Mode | null {
  const value = (raw ?? "").trim().toLowerCase()
  return value == "text" || value == "code" || value == "ui" ? value : null
}

function winnerOf(raw?: string): Winner | null {
  const value = (raw ?? "").trim().toLowerCase()
  if (value == "a") return "A"
  if (value == "b") return "B"
  if (value == "tie" || value == "draw" || value == "t") return "tie"
  return null
}

function signed(points: number): string {
  return points >= 0 ? `+${points}` : `${points}`
}

function sideText(side: Side, hide: boolean): string {
  if (hide) return "••••"
  const ms = side.ttftMs != null ? ` ${UI.Style.TEXT_DIM}${side.ttftMs}ms${UI.Style.TEXT_NORMAL}` : ""
  return `${side.model}${ms}`
}

export function renderList(battles: Battle[], reveal = false): string {
  const lines: string[] = []
  for (const battle of battles) {
    const hide = battle.vote == null && !reveal
    const mark = battle.vote
      ? `${UI.Style.TEXT_SUCCESS}✓ ${battle.vote.winner}${UI.Style.TEXT_NORMAL}`
      : `${UI.Style.TEXT_DIM}awaiting vote${UI.Style.TEXT_NORMAL}`
    lines.push(
      ` ${UI.Style.TEXT_INFO_BOLD}${battle.id}${UI.Style.TEXT_NORMAL} ${UI.Style.TEXT_DIM}[${battle.mode}]${UI.Style.TEXT_NORMAL}` +
        `  A ${sideText(battle.a, hide)}  vs  B ${sideText(battle.b, hide)}  ${mark}`,
    )
  }
  return lines.join("\n")
}

export function renderBattle(battle: Battle, reveal = false): string {
  const hide = battle.vote == null && !reveal
  const lines = [
    `${UI.Style.TEXT_HIGHLIGHT_BOLD}Kilo Arena battle ${battle.id}${UI.Style.TEXT_NORMAL}  ${UI.Style.TEXT_DIM}${battle.mode}${UI.Style.TEXT_NORMAL}`,
    `${UI.Style.TEXT_DIM}prompt:${UI.Style.TEXT_NORMAL} ${battle.prompt}`,
    ` A ${sideText(battle.a, hide)}`,
    ` B ${sideText(battle.b, hide)}`,
  ]
  if (battle.vote) {
    lines.push(
      `${UI.Style.TEXT_SUCCESS_BOLD}✓ winner ${battle.vote.winner}${UI.Style.TEXT_NORMAL} ${UI.Style.TEXT_DIM}by ${battle.vote.voter}${UI.Style.TEXT_NORMAL}`,
    )
  } else {
    lines.push(`${UI.Style.TEXT_DIM}blind — vote with: kilo arena vote ${battle.id} <A|B|tie>${UI.Style.TEXT_NORMAL}`)
  }
  return lines.join("\n")
}

export function renderRank(rows: RankRow[]): string {
  const lines: string[] = []
  for (const row of rows) {
    const medal = MEDAL[row.rank - 1] ?? `${String(row.rank).padStart(2)}.`
    lines.push(
      `${medal}  ${row.model.padEnd(24)}${UI.Style.TEXT_HIGHLIGHT_BOLD}${row.elo}${UI.Style.TEXT_NORMAL} elo  ` +
        `${UI.Style.TEXT_DIM}${row.games}g ${row.wins}W/${row.losses}L/${row.ties}T  ${Math.round(row.winRate * 100)}%${UI.Style.TEXT_NORMAL}`,
    )
  }
  return lines.join("\n")
}

export async function handleList(args: Deps & { limit?: number; reveal?: boolean; json?: boolean }) {
  const out = sink(args)
  const { open } = await import("@/kilocode/arena/center")
  const arena = await open({ dir: await arenaDir(args.dir), user: args.user, now: args.now })
  const battles = await arena.list(args.limit ?? 20)
  if (args.json) {
    out(JSON.stringify({ stats: await arena.stats(), battles }, null, 2))
    return
  }
  const stats = await arena.stats()
  out(
    `${UI.Style.TEXT_HIGHLIGHT_BOLD}Kilo Arena${UI.Style.TEXT_NORMAL}  battles ${stats.battles}` +
      ` · votes ${stats.votes} · models ${stats.models} · avg TTFT ${stats.avgTtftMs}ms`,
  )
  if (battles.length == 0) {
    out(`${UI.Style.TEXT_DIM}no battles yet — record one with \`kilo arena new\`${UI.Style.TEXT_NORMAL}`)
    return
  }
  out(renderList(battles, args.reveal))
  out(`\n${UI.Style.TEXT_DIM}vote with: kilo arena vote <id> <A|B|tie>${UI.Style.TEXT_NORMAL}`)
}

export async function handleNew(args: Deps & {
  mode?: string
  prompt?: string
  a?: string
  b?: string
  providerA?: string
  providerB?: string
  ttftA?: number
  ttftB?: number
  renderA?: string
  renderB?: string
  json?: boolean
}) {
  const out = sink(args)
  const mode = modeOf(args.mode)
  if (mode == null) return fail(out, "--mode must be text, code, or ui")
  const { open } = await import("@/kilocode/arena/center")
  const arena = await open({ dir: await arenaDir(args.dir), user: args.user, now: args.now })
  const battle = await arena
    .create({
      mode,
      prompt: args.prompt ?? "",
      a: { model: (args.a ?? "").trim(), provider: args.providerA, ttftMs: args.ttftA, render: args.renderA },
      b: { model: (args.b ?? "").trim(), provider: args.providerB, ttftMs: args.ttftB, render: args.renderB },
    })
    .catch((err: unknown) => {
      fail(out, err instanceof Error ? err.message : String(err))
      return undefined
    })
  if (battle == null) return
  if (args.json) {
    out(JSON.stringify(battle, null, 2))
    return
  }
  out(`${UI.Style.TEXT_SUCCESS_BOLD}✓ Battle ${battle.id} recorded${UI.Style.TEXT_NORMAL} ${UI.Style.TEXT_DIM}(${mode})${UI.Style.TEXT_NORMAL}`)
  out(renderBattle(battle, true))
}

export async function handleShow(args: Deps & { id?: string; reveal?: boolean; json?: boolean }) {
  const out = sink(args)
  const id = (args.id ?? "").trim()
  const { open } = await import("@/kilocode/arena/center")
  const arena = await open({ dir: await arenaDir(args.dir), user: args.user, now: args.now })
  const battle = await arena.get(id)
  if (battle == null) return fail(out, `no battle ${id}`)
  if (args.json) {
    out(JSON.stringify(battle, null, 2))
    return
  }
  out(renderBattle(battle, args.reveal))
}

export async function handleVote(args: Deps & { id?: string; winner?: string; questDir?: string; json?: boolean }) {
  const out = sink(args)
  const id = (args.id ?? "").trim()
  const winner = winnerOf(args.winner)
  if (winner == null) return fail(out, "winner must be A, B, or tie")
  const { open } = await import("@/kilocode/arena/center")
  const dir = await arenaDir(args.dir)
  const arena = await open({ dir, user: args.user, now: args.now })
  const result = await arena.vote({ id, winner, voter: args.user })
  if (!result.ok) {
    if (result.why == "missing") return fail(out, `no battle ${id}`)
    out(`${UI.Style.TEXT_WARNING}battle ${id} already voted${UI.Style.TEXT_NORMAL}`)
    return
  }
  const questDir = args.questDir ?? path.join(path.dirname(dir), "quest")
  const { open: openQuest } = await import("@/kilocode/quest/center")
  const center = await openQuest({ dir: questDir, user: args.user, now: args.now })
  const { completed } = await center.record({
    type: "ARENA_VOTE",
    at: arena.now(),
    data: { mode: result.battle.mode, winner },
  })
  if (args.json) {
    out(
      JSON.stringify(
        {
          ok: true,
          id,
          winner,
          deltas: result.deltas,
          a: { model: result.battle.a.model, elo: result.ratings.a.elo },
          b: { model: result.battle.b.model, elo: result.ratings.b.elo },
          quest: completed.map((item) => item.def.id),
        },
        null,
        2,
      ),
    )
    return
  }
  out(`${UI.Style.TEXT_SUCCESS_BOLD}✓ Vote recorded${UI.Style.TEXT_NORMAL}  ${id} → ${winner}`)
  out(` A ${result.battle.a.model}  ${signed(result.deltas.a)} → ${result.ratings.a.elo}`)
  out(` B ${result.battle.b.model}  ${signed(result.deltas.b)} → ${result.ratings.b.elo}`)
  for (const item of completed) {
    out(
      `${UI.Style.TEXT_SUCCESS_BOLD}✓ Quest complete: ${item.def.title}${UI.Style.TEXT_NORMAL}` +
        `  ${UI.Style.TEXT_WARNING}+$${(item.def.reward.cents / 100).toFixed(2)} + ${item.def.reward.xp} XP${UI.Style.TEXT_NORMAL}`,
    )
  }
}

export async function handleRank(args: Deps & { limit?: number; json?: boolean }) {
  const out = sink(args)
  const { open } = await import("@/kilocode/arena/center")
  const arena = await open({ dir: await arenaDir(args.dir), user: args.user, now: args.now })
  const rows = await arena.leaderboard(args.limit ?? 100)
  const stats = await arena.stats()
  if (args.json) {
    out(JSON.stringify({ stats, entries: rows }, null, 2))
    return
  }
  out(
    `${UI.Style.TEXT_HIGHLIGHT_BOLD}Kilo Arena Elo Leaderboard${UI.Style.TEXT_NORMAL}  battles ${stats.battles}` +
      ` · votes ${stats.votes} · models ${stats.models}`,
  )
  if (rows.length == 0) {
    out(`${UI.Style.TEXT_DIM}no rated models yet — record a battle with \`kilo arena new\`${UI.Style.TEXT_NORMAL}`)
    return
  }
  out(renderRank(rows))
}

const jsonOpt = { describe: "output as JSON", type: "boolean" as const, default: false }
const userOpt = { describe: "user id (defaults to local)", type: "string" as const }

export const ArenaCommand = cmd({
  command: "arena",
  describe: "Kilo Arena: blind model battles, TTFT measurement, voting, and the Elo leaderboard",
  builder: (yargs: Argv) =>
    yargs
      .option("json", jsonOpt)
      .option("user", userOpt)
      .command(
        "list",
        "list recent battles",
        (y: Argv) =>
          y
            .option("limit", { describe: "max battles to show", type: "number", default: 20 })
            .option("reveal", { describe: "show model names for unvoted battles", type: "boolean", default: false })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) => handleList({ limit: args.limit, reveal: args.reveal, json: args.json, user: args.user }),
      )
      .command(
        "new",
        "record a blind battle between two models",
        (y: Argv) =>
          y
            .option("mode", { describe: "battle mode: text, code, or ui", type: "string", default: "text" })
            .option("prompt", { describe: "the prompt both models answered", type: "string" })
            .option("a", { describe: "model id for side A", type: "string" })
            .option("b", { describe: "model id for side B", type: "string" })
            .option("provider-a", { describe: "provider label for side A", type: "string" })
            .option("provider-b", { describe: "provider label for side B", type: "string" })
            .option("ttft-a", { describe: "measured first-token latency for A (ms)", type: "number" })
            .option("ttft-b", { describe: "measured first-token latency for B (ms)", type: "number" })
            .option("render-a", { describe: "render artifact hash or url for A (ui mode)", type: "string" })
            .option("render-b", { describe: "render artifact hash or url for B (ui mode)", type: "string" })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) =>
          handleNew({
            mode: args.mode,
            prompt: args.prompt,
            a: args.a,
            b: args.b,
            providerA: args.providerA,
            providerB: args.providerB,
            ttftA: args.ttftA,
            ttftB: args.ttftB,
            renderA: args.renderA,
            renderB: args.renderB,
            json: args.json,
            user: args.user,
          }),
      )
      .command(
        "show <id>",
        "show a battle (blind until voted)",
        (y: Argv) =>
          y
            .positional("id", { describe: "battle id", type: "string" })
            .option("reveal", { describe: "show model names even before voting", type: "boolean", default: false })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) => handleShow({ id: args.id, reveal: args.reveal, json: args.json, user: args.user }),
      )
      .command(
        "vote <id> <winner>",
        "vote on a battle (A, B, or tie)",
        (y: Argv) =>
          y
            .positional("id", { describe: "battle id", type: "string" })
            .positional("winner", { describe: "A, B, or tie", type: "string" })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) => handleVote({ id: args.id, winner: args.winner, json: args.json, user: args.user }),
      )
      .command(
        "rank",
        "show the Elo leaderboard",
        (y: Argv) =>
          y
            .option("limit", { describe: "max models to show", type: "number", default: 100 })
            .option("json", jsonOpt)
            .option("user", userOpt),
        async (args) => handleRank({ limit: args.limit, json: args.json, user: args.user }),
      ),
  handler: async (args) => {
    await handleList({ json: args.json, user: args.user })
  },
})

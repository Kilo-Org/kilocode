import { START_ELO, delta, scoreOf } from "./elo"
import { fileStore } from "@/kilocode/quest/store"
import type { Store } from "@/kilocode/quest/types"
import type { Battle, Mode, RankRow, Rating, Side, Stats, Winner } from "./types"

const MODES: Mode[] = ["text", "code", "ui"]

type State = {
  seq: number
  battles: Record<string, Battle>
  order: string[]
  ratings: Record<string, Rating>
}

const empty = (): State => ({ seq: 0, battles: {}, order: [], ratings: {} })

export type CreateInput = { mode: Mode; prompt: string; a: Side; b: Side }
export type VoteInput = { id: string; winner: Winner; voter?: string }
export type VoteResult =
  | { ok: true; battle: Battle; deltas: { a: number; b: number }; ratings: { a: Rating; b: Rating } }
  | { ok: false; why: "missing" | "voted"; battle?: Battle }

export type OpenOpts = { store?: Store; dir?: string; user?: string; now?: () => number }

export async function open(opts: OpenOpts = {}) {
  const now = opts.now ?? Date.now
  const user = opts.user ?? "local"
  const dir = opts.dir
  if (opts.store == null && dir == null) throw new Error("open() needs a store or a dir")
  const store = opts.store ?? fileStore(dir!)

  async function load(): Promise<State> {
    return (await store.get<State>("arena")) ?? empty()
  }

  async function save(state: State) {
    await store.set("arena", state)
  }

  function rating(state: State, model: string): Rating {
    return (state.ratings[model] ??= { model, elo: START_ELO, games: 0, wins: 0, losses: 0, ties: 0, lastAt: 0 })
  }

  async function create(input: CreateInput): Promise<Battle> {
    if (!MODES.includes(input.mode)) throw new Error(`unknown arena mode: ${input.mode}`)
    const prompt = input.prompt.trim()
    if (prompt.length == 0) throw new Error("arena battle needs a prompt")
    const a = input.a.model.trim()
    const b = input.b.model.trim()
    if (a.length == 0 || b.length == 0) throw new Error("arena battle needs a model for each side")
    if (a == b) throw new Error("arena battle needs two different models")
    const state = await load()
    const at = now()
    const id = `b${String(++state.seq).padStart(4, "0")}`
    rating(state, a)
    rating(state, b)
    const battle: Battle = { id, mode: input.mode, prompt, at, a: { ...input.a, model: a }, b: { ...input.b, model: b } }
    state.battles[id] = battle
    state.order.unshift(id)
    await save(state)
    return battle
  }

  async function get(id: string): Promise<Battle | undefined> {
    return (await load()).battles[id]
  }

  async function list(limit = 20): Promise<Battle[]> {
    const state = await load()
    return state.order.slice(0, limit).map((id) => state.battles[id])
  }

  async function vote(input: VoteInput): Promise<VoteResult> {
    const state = await load()
    const battle = state.battles[input.id]
    if (battle == null) return { ok: false, why: "missing" }
    if (battle.vote != null) return { ok: false, why: "voted", battle }
    const at = now()
    const ra = rating(state, battle.a.model)
    const rb = rating(state, battle.b.model)
    const change = delta(ra.elo, rb.elo, scoreOf(input.winner))
    ra.elo += change
    rb.elo -= change
    ra.games += 1
    rb.games += 1
    ra.lastAt = at
    rb.lastAt = at
    if (input.winner == "A") {
      ra.wins += 1
      rb.losses += 1
    } else if (input.winner == "B") {
      rb.wins += 1
      ra.losses += 1
    } else {
      ra.ties += 1
      rb.ties += 1
    }
    battle.vote = { winner: input.winner, voter: input.voter ?? user, at }
    await save(state)
    return { ok: true, battle, deltas: { a: change, b: -change }, ratings: { a: ra, b: rb } }
  }

  function order(state: State, limit: number): RankRow[] {
    return Object.values(state.ratings)
      .sort((x, y) => y.elo - x.elo || y.games - x.games || y.wins - x.wins || x.model.localeCompare(y.model))
      .slice(0, limit)
      .map((row, i) => ({
        rank: i + 1,
        model: row.model,
        elo: row.elo,
        games: row.games,
        wins: row.wins,
        losses: row.losses,
        ties: row.ties,
        winRate: row.games == 0 ? 0 : row.wins / row.games,
      }))
  }

  async function leaderboard(limit = 100): Promise<RankRow[]> {
    return order(await load(), limit)
  }

  async function rankOf(model: string) {
    const rows = order(await load(), Number.POSITIVE_INFINITY)
    const found = rows.find((row) => row.model == model)
    return { rank: found?.rank ?? null, elo: found?.elo ?? START_ELO, games: found?.games ?? 0 }
  }

  async function stats(): Promise<Stats> {
    const state = await load()
    const battles = Object.values(state.battles)
    const ttft = battles
      .flatMap((battle) => [battle.a.ttftMs, battle.b.ttftMs])
      .filter((value): value is number => typeof value == "number")
    return {
      battles: battles.length,
      votes: battles.filter((battle) => battle.vote != null).length,
      models: Object.keys(state.ratings).length,
      avgTtftMs: ttft.length == 0 ? 0 : Math.round(ttft.reduce((sum, value) => sum + value, 0) / ttft.length),
    }
  }

  return { user, now, create, get, list, vote, leaderboard, rankOf, stats }
}

export type Arena = Awaited<ReturnType<typeof open>>

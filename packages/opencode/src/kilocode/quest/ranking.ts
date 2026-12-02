import type { Store } from "./types"

export type Tier = { min: number; max: number; cents: number; badge: string; passDays?: number }

// Spec §14: fixed $100.00 monthly prize pool.
// 1500 + 2*800 + 7*300 + 20*100 + 20*60 + 50*32 = 10000 cents.
export const TIERS: Tier[] = [
  { min: 1, max: 1, cents: 1500, badge: "grand-architect", passDays: 30 },
  { min: 2, max: 3, cents: 800, badge: "master-builder", passDays: 14 },
  { min: 4, max: 10, cents: 300, badge: "top-10-contributor", passDays: 7 },
  { min: 11, max: 30, cents: 100, badge: "elite-quester" },
  { min: 31, max: 50, cents: 60, badge: "active-developer", passDays: 3 },
  { min: 51, max: 100, cents: 32, badge: "top-100-finisher" },
]

export const BUDGET_CENTS = 10_000
export const TOP_N = 100

export function tier(rank: number): Tier | undefined {
  return TIERS.find((t) => rank >= t.min && rank <= t.max)
}

export function tierBudget(): number {
  return TIERS.reduce((sum, t) => sum + (t.max - t.min + 1) * t.cents, 0)
}

type Entry = { xp: number; seq: number }
export type SettleRow = { user: string; rank: number; xp: number; cents: number; badge?: string; passDays?: number }
type State = { seq: number; entries: Record<string, Entry>; settled?: { at: number; rows: SettleRow[] } }

const empty = (): State => ({ seq: 0, entries: {} })

export function openRanking(opts: { store: Store; now: () => number }) {
  const { store, now } = opts

  async function load(month: string): Promise<State> {
    return (await store.get<State>(`rank:${month}`)) ?? empty()
  }

  async function gain(user: string, xp: number, month: string) {
    if (xp <= 0) return
    const state = await load(month)
    const entry = state.entries[user] ?? { xp: 0, seq: 0 }
    entry.xp += xp
    entry.seq = ++state.seq
    state.entries[user] = entry
    await store.set(`rank:${month}`, state)
  }

  function orderSync(state: State, limit = TOP_N) {
    return Object.entries(state.entries)
      .map(([user, entry]) => ({ user, xp: entry.xp, seq: entry.seq }))
      .sort((a, b) => b.xp - a.xp || a.seq - b.seq || a.user.localeCompare(b.user))
      .slice(0, limit)
      .map((row, i) => ({ rank: i + 1, ...row }))
  }

  async function standings(month: string, limit = TOP_N) {
    return orderSync(await load(month), limit)
  }

  async function rankOf(user: string, month: string) {
    const state = await load(month)
    const rows = orderSync(state, Number.POSITIVE_INFINITY)
    const found = rows.find((row) => row.user == user)
    return { rank: found?.rank ?? null, xp: state.entries[user]?.xp ?? 0 }
  }

  async function settledRows(month: string): Promise<SettleRow[] | null> {
    return (await load(month)).settled?.rows ?? null
  }

  // Idempotent month-end settlement: pays out exactly once per month via `pay`.
  async function settle(month: string, pay: (row: SettleRow) => Promise<void>) {
    const state = await load(month)
    if (state.settled) return { again: true, rows: state.settled.rows }
    const rows: SettleRow[] = orderSync(state).map((row) => {
      const t = tier(row.rank)
      return {
        user: row.user,
        rank: row.rank,
        xp: row.xp,
        cents: t?.cents ?? 0,
        badge: t?.badge,
        passDays: t?.passDays,
      }
    })
    for (const row of rows) {
      if (row.cents > 0) await pay(row)
    }
    state.settled = { at: now(), rows }
    await store.set(`rank:${month}`, state)
    return { again: false, rows }
  }

  return { gain, standings, rankOf, settle, settledRows }
}

export type Ranking = ReturnType<typeof openRanking>

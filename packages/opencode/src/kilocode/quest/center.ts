import { Catalog } from "./catalog"
import { openCredits, fmt } from "./credits"
import { openQuest } from "./engine"
import { monthKey } from "./kst"
import { openRanking, type SettleRow } from "./ranking"
import { fileStore } from "./store"
import type { Completed, QuestEvent, Store } from "./types"

export type OpenOpts = { store?: Store; dir?: string; user?: string; now?: () => number }

export async function open(opts: OpenOpts = {}) {
  const now = opts.now ?? Date.now
  const user = opts.user ?? "local"
  const dir = opts.dir
  if (opts.store == null && dir == null) throw new Error("open() needs a store or a dir")
  const store = opts.store ?? fileStore(dir!)
  const quest = openQuest({ store, user, now })
  const credits = openCredits({ store, user, now })
  const ranking = openRanking({ store, now })
  const badgeKey = `badges:${user}`

  async function record(event: QuestEvent): Promise<{ completed: Completed[]; balance: number }> {
    const completed = await quest.record(event)
    let balance: number | undefined
    for (const item of completed) {
      balance = await credits.grant(item.def.reward.cents, `quest:${item.def.id}`)
      await ranking.gain(user, item.def.reward.xp, monthKey(event.at))
      if (item.def.reward.badge) await addBadge(item.def.reward.badge)
    }
    return { completed, balance: balance ?? (await credits.status()).balance }
  }

  async function addBadge(badge: string) {
    const list = (await store.get<string[]>(badgeKey)) ?? []
    if (list.includes(badge)) return
    list.push(badge)
    await store.set(badgeKey, list)
  }

  async function badges(): Promise<string[]> {
    return (await store.get<string[]>(badgeKey)) ?? []
  }

  async function settle(month: string) {
    const pay = async (row: SettleRow) => {
      await credits.grant(row.cents, `rank:${month}:#${row.rank}`)
      if (row.badge) await addBadge(row.badge)
      if (row.passDays != null) await credits.grantPass(`rank:${month}:${row.user}`, row.passDays)
    }
    return ranking.settle(month, pay)
  }

  async function status() {
    const [credit, rank, badgeList, rows] = await Promise.all([
      credits.status(),
      ranking.rankOf(user, monthKey(now())),
      badges(),
      quest.snapshot(),
    ])
    const done = rows.filter((row) => row.done).length
    return {
      user,
      balance: credit.balance,
      balanceLabel: fmt(credit.balance),
      earned: credit.earned,
      checkinPool: credit.checkinPool,
      starter: credit.starter,
      streak: credit.streak,
      todayDone: credit.todayDone,
      pass: credit.pass,
      rank: rank.rank,
      xp: rank.xp,
      activeQuests: rows.length,
      doneQuests: done,
      badges: badgeList,
    }
  }

  return { user, now, quest, credits, ranking, record, settle, status, badges, catalog: Catalog }
}

export type Center = Awaited<ReturnType<typeof open>>

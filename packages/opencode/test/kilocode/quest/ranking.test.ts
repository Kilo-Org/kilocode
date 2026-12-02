import { describe, expect, test } from "bun:test"
import { BUDGET_CENTS, TIERS, openRanking, tierBudget } from "@/kilocode/quest/ranking"
import { memoryStore } from "@/kilocode/quest/store"

const MONTH = "2026-12"

function clock(start: number) {
  let at = start
  return { now: () => at, tick: (ms: number) => (at += ms) }
}

describe("ranking", () => {
  test("tier payouts spend exactly the fixed $100.00 budget", () => {
    expect(tierBudget()).toBe(BUDGET_CENTS)
    expect(BUDGET_CENTS).toBe(10_000)
    expect(TIERS[0].badge).toBe("grand-architect")
    expect(TIERS[0].passDays).toBe(30)
  })

  test("standings order by xp then first-to-reach", async () => {
    const clock1 = clock(0)
    const store = memoryStore()
    const ranking = openRanking({ store, now: clock1.now })
    await ranking.gain("late", 100, MONTH)
    await ranking.gain("early", 100, MONTH)
    const rows = await ranking.standings(MONTH)
    expect(rows.map((row) => row.user)).toEqual(["late", "early"])
    await ranking.gain("early", 50, MONTH)
    const updated = await ranking.standings(MONTH)
    expect(updated[0].user).toBe("early")
    expect(updated[0].xp).toBe(150)
  })

  test("rankOf reports the caller position", async () => {
    const ranking = openRanking({ store: memoryStore(), now: () => 0 })
    await ranking.gain("a", 10, MONTH)
    await ranking.gain("b", 20, MONTH)
    expect(await ranking.rankOf("a", MONTH)).toEqual({ rank: 2, xp: 10 })
    expect(await ranking.rankOf("ghost", MONTH)).toEqual({ rank: null, xp: 0 })
  })

  test("settle pays top 100 once and is idempotent", async () => {
    const clock1 = clock(0)
    const store = memoryStore()
    const ranking = openRanking({ store, now: clock1.now })
    for (let i = 1; i <= 3; i++) await ranking.gain(`user${i}`, i * 10, MONTH)
    const paid: string[] = []
    const first = await ranking.settle(MONTH, async (row) => {
      paid.push(`${row.user}:${row.cents}`)
    })
    expect(first.again).toBe(false)
    // ranks 2 and 3 both sit in the master-builder tier
    expect(paid).toEqual(["user3:1500", "user2:800", "user1:800"])
    expect(first.rows[0].badge).toBe("grand-architect")
    expect(first.rows[0].passDays).toBe(30)
    expect(first.rows[1].badge).toBe("master-builder")
    expect(first.rows[1].passDays).toBe(14)
    expect(first.rows[2].badge).toBe("master-builder")
    const again = await ranking.settle(MONTH, async () => {
      paid.push("double-pay!")
    })
    expect(again.again).toBe(true)
    expect(paid).toHaveLength(3)
    expect((await ranking.settledRows(MONTH))?.length).toBe(3)
  })
})

import { describe, expect, test } from "bun:test"
import { open } from "@/kilocode/quest/center"
import { memoryStore } from "@/kilocode/quest/store"

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1, 0, 0)

function clock(start: number) {
  let at = start
  return { now: () => at, tick: (ms: number) => (at += ms) }
}

describe("center", () => {
  test("quest completion pays credits, ranks XP, and awards badges", async () => {
    const clock1 = clock(T0)
    const center = await open({ store: memoryStore(), user: "alice", now: clock1.now })
    await center.credits.grantStarter()
    const { completed, balance } = await center.record({ type: "DEPLOY_SUCCESS", at: clock1.now() })
    expect(completed.map((item) => item.def.id)).toContain("first-fullstack-launch")
    expect(balance).toBe(530) // 500 starter + 30 launch reward
    const rank = await center.ranking.rankOf("alice", "2026-12")
    expect(rank.xp).toBeGreaterThanOrEqual(300)
    expect((await center.badges()).length).toBe(0)
    await center.record({ type: "CANARY_HEALTHY", at: clock1.now() })
    const status = await center.status()
    expect(status.balance).toBe(530)
    expect(status.starter).toBe(true)
    expect(status.activeQuests).toBe(49)
    expect(status.doneQuests).toBeGreaterThanOrEqual(1)
  })

  test("badges accumulate from quest rewards", async () => {
    const clock1 = clock(T0)
    const center = await open({ store: memoryStore(), user: "bob", now: clock1.now })
    for (let i = 0; i < 7; i++) {
      await center.record({ type: "CANARY_HEALTHY", at: clock1.now() })
      clock1.tick(DAY)
    }
    expect(await center.badges()).toEqual(["verified-node"])
  })

  test("monthly settle routes payouts, badges, and passes into credits", async () => {
    const clock1 = clock(T0)
    const center = await open({ store: memoryStore(), user: "champion", now: clock1.now })
    await center.ranking.gain("champion", 5_000, "2026-12")
    const out = await center.settle("2026-12")
    expect(out.again).toBe(false)
    const top = out.rows[0]
    expect(top.user).toBe("champion")
    expect(top.cents).toBe(1500)
    expect(top.badge).toBe("grand-architect")
    expect(top.passDays).toBe(30)
    const status = await center.status()
    expect(status.balance).toBe(1500)
    expect(await center.badges()).toEqual(["grand-architect"])
    expect(status.pass?.minutes).toBe(30 * 24 * 60)
    const again = await center.settle("2026-12")
    expect(again.again).toBe(true)
    expect((await center.status()).balance).toBe(1500)
  })

  test("checkin command flow feeds the hidden mission engine", async () => {
    const clock1 = clock(T0)
    const center = await open({ store: memoryStore(), user: "dave", now: clock1.now })
    await center.credits.checkin()
    const { completed } = await center.record({ type: "CHECKIN", at: clock1.now() })
    expect(completed.every((item) => item.def.group != "hidden" || item.def.id == "midnight-hacker")).toBe(true)
  })
})

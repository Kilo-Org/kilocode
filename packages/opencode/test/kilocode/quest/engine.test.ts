import { describe, expect, test } from "bun:test"
import { Catalog } from "@/kilocode/quest/catalog"
import { openQuest } from "@/kilocode/quest/engine"
import { memoryStore } from "@/kilocode/quest/store"

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1, 0, 0) // 2026-12-01 09:00 KST

function clock(start: number) {
  let at = start
  return { now: () => at, tick: (ms: number) => (at += ms) }
}

function engine(now: () => number) {
  return openQuest({ store: memoryStore(), user: "u", now })
}

function hiddenOn(at: number) {
  return Catalog.active(at).find((def) => def.group == "hidden")!
}

function dayOffsetFor(hiddenId: string): number {
  for (let offset = 0; offset < 10; offset++) {
    if (hiddenOn(T0 + offset * DAY).id == hiddenId) return offset
  }
  throw new Error(`hidden quest never rotates in: ${hiddenId}`)
}

describe("quest engine", () => {
  test("single-event quests complete once and stay done", async () => {
    const clock1 = clock(T0)
    const quest = engine(clock1.now)
    const first = await quest.record({ type: "DEPLOY_SUCCESS", at: clock1.now() })
    expect(first.map((item) => item.def.id)).toContain("first-fullstack-launch")
    const replay = await quest.record({ type: "DEPLOY_SUCCESS", at: clock1.now() })
    expect(replay.map((item) => item.def.id)).not.toContain("first-fullstack-launch")
  })

  test("field predicates gate completion", async () => {
    const quest = engine(() => T0)
    const weak = await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { savedPct: 40 } })
    expect(weak.filter((item) => item.def.id == "zero-token-ninja")).toHaveLength(0)
    await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { savedPct: 80 } })
    const done = await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { savedPct: 90 } })
    expect(done.filter((item) => item.def.id == "zero-token-ninja")).toHaveLength(0) // goal 5
    const rows = await quest.snapshot()
    const ninja = rows.find((row) => row.def.id == "zero-token-ninja")!
    expect(ninja.count).toBe(2) // the 40% event did not count
  })

  test("after + withinMs pairs must happen in order on the same KST day", async () => {
    const clock1 = clock(T0)
    const quest = engine(clock1.now)
    await quest.record({ type: "DEPLOY_SUCCESS", at: clock1.now() })
    const noPair = await quest.record({ type: "PROJECT_CREATED", at: clock1.now() })
    expect(noPair.filter((item) => item.def.id == "speedrunner")).toHaveLength(0)
    const late = await quest.record({ type: "DEPLOY_SUCCESS", at: clock1.now() + 200_000 })
    expect(late.filter((item) => item.def.id == "speedrunner")).toHaveLength(0)
    const fresh = openQuest({ store: memoryStore(), user: "u", now: clock1.now })
    await fresh.record({ type: "PROJECT_CREATED", at: clock1.now() })
    const fast = await fresh.record({ type: "DEPLOY_SUCCESS", at: clock1.now() + 60_000 })
    expect(fast.filter((item) => item.def.id == "speedrunner")).toHaveLength(1)
  })

  test("dailyStreak quests count distinct KST days", async () => {
    const clock1 = clock(T0)
    const quest = engine(clock1.now)
    let completed: string[] = []
    for (let i = 0; i < 7; i++) {
      const out = await quest.record({ type: "CANARY_HEALTHY", at: clock1.now() })
      completed = out.map((item) => item.def.id)
      clock1.tick(DAY)
    }
    expect(completed).toContain("uptime-master-1")
    const rows = await quest.snapshot()
    expect(rows.find((row) => row.def.id == "uptime-master-1")!.done).toBe(true)
  })

  test("sum quests accumulate payload fields across events", async () => {
    const quest = engine(() => T0)
    await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { tokensSaved: 400_000 } })
    await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { tokensSaved: 300_000 } })
    const done = await quest.record({ type: "AST_PATCH_APPLIED", at: T0, data: { tokensSaved: 300_000 } })
    expect(done.map((item) => item.def.id)).toContain("ast-million")
  })

  test("hidden missions evaluate their blind condition only on their active day", async () => {
    const offset = dayOffsetFor("midnight-hacker")
    const at = T0 + offset * DAY
    const clock1 = clock(at - 9 * 3_600_000) // 15:00 UTC == 00:00 KST
    const quest = engine(clock1.now)
    const hit = await quest.record({ type: "CHECKIN", at: clock1.now() })
    expect(hit.map((item) => item.def.id)).toContain("midnight-hacker")
    const nextDay = T0 + (offset + 1) * DAY
    expect(hiddenOn(nextDay).id).not.toBe("midnight-hacker")
    const other = engine(() => nextDay)
    const miss = await other.record({ type: "CHECKIN", at: nextDay })
    expect(miss.map((item) => item.def.id)).not.toContain("midnight-hacker")
  })

  test("early-bird window is inclusive between hour 5 and 6 KST", async () => {
    const offset = dayOffsetFor("early-bird")
    const dayStartUtc = T0 + offset * DAY
    const quest = engine(() => dayStartUtc - 4 * 3_600_000) // 05:00 KST
    const hit = await quest.record({ type: "CHECKIN", at: dayStartUtc - 4 * 3_600_000 })
    expect(hit.map((item) => item.def.id)).toContain("early-bird")
  })

  test("monthly quests reset when the KST month rolls over", async () => {
    const clock1 = clock(T0)
    const quest = engine(clock1.now)
    for (let i = 0; i < 3; i++) await quest.record({ type: "MCP_SERVER_CREATED", at: clock1.now() })
    const dec = await quest.snapshot()
    const triple = dec.find((row) => row.def.id == "mcp-triple")!
    if (Catalog.active(T0).some((def) => def.id == "mcp-triple")) expect(triple.done).toBe(true)
    clock1.tick(31 * DAY) // 2027-01
    const jan = await quest.snapshot()
    const janTriple = jan.find((row) => row.def.id == "mcp-triple")
    if (janTriple) {
      expect(janTriple.period).not.toBe(triple.period)
      expect(janTriple.done).toBe(false)
      expect(janTriple.count).toBe(0)
    }
  })

  test("snapshot lists every active quest with progress", async () => {
    const quest = engine(() => T0)
    const rows = await quest.snapshot()
    expect(rows).toHaveLength(49) // 42 permanent + 6 monthly + 1 hidden
    expect(rows.every((row) => row.goal >= 1)).toBe(true)
    expect(rows.filter((row) => row.def.group == "hidden")).toHaveLength(1)
  })
})

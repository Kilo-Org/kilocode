import { describe, expect, test } from "bun:test"
import { Catalog } from "@/kilocode/quest/catalog"
import { dayIndex, monthIndex } from "@/kilocode/quest/kst"

const AT = Date.UTC(2026, 11, 1, 0, 0) // 2026-12-01 09:00 KST

describe("catalog", () => {
  test("holds exactly 60 quests in the spec groups", () => {
    expect(Catalog.permanent).toHaveLength(42)
    expect(Catalog.monthlyPool).toHaveLength(8)
    expect(Catalog.hiddenPool).toHaveLength(10)
    expect(Catalog.all).toHaveLength(60)
    const groups = Object.groupBy(Catalog.permanent, (def) => def.group)
    expect(groups.ecosystem).toHaveLength(8)
    expect(groups.cli).toHaveLength(12)
    expect(groups.ui).toHaveLength(8)
    expect(groups.backend).toHaveLength(8)
    expect(groups.bots).toHaveLength(6)
  })

  test("ids are unique", () => {
    const ids = Catalog.all.map((def) => def.id)
    expect(new Set(ids).size).toBe(60)
  })

  test("private BYOK pays exactly 0.1x of the public pool reward", () => {
    const pub = Catalog.byId.get("public-api-pioneer")!
    const priv = Catalog.byId.get("private-byok")!
    expect(priv.reward.cents).toBe(Math.round(pub.reward.cents * 0.1))
    expect(priv.reward.xp).toBe(Math.round(pub.reward.xp * 0.1))
    expect(priv.reward.cents).toBe(10)
    expect(priv.reward.xp).toBe(50)
  })

  test("monthly rotation picks 6 deterministically and covers the pool over time", () => {
    const m = monthIndex(AT)
    const picks = Catalog.active(AT).filter((def) => def.group == "monthly").map((def) => def.id)
    expect(picks).toHaveLength(6)
    expect(new Set(picks).size).toBe(6)
    const again = Catalog.active(AT + 3_600_000).filter((def) => def.group == "monthly").map((def) => def.id)
    expect(again).toEqual(picks)
    const nextMonth = Catalog.active(Date.UTC(2027, 0, 15)).filter((def) => def.group == "monthly").map((def) => def.id)
    expect(nextMonth).not.toEqual(picks)
    const seen = new Set<string>()
    for (let i = 0; i < 8; i++) {
      for (const def of Catalog.active(Date.UTC(2027, i, 10)).filter((def2) => def2.group == "monthly")) seen.add(def.id)
    }
    expect(seen.size).toBe(8)
    expect(m).toBe(2026 * 12 + 11)
  })

  test("exactly one hidden mission is active per day", () => {
    const hidden = Catalog.active(AT).filter((def) => def.group == "hidden")
    expect(hidden).toHaveLength(1)
    expect(hidden[0].hint).toBeString()
    const tomorrow = Catalog.active(AT + 86_400_000).filter((def) => def.group == "hidden")
    expect(tomorrow).toHaveLength(1)
    expect(tomorrow[0].id).toBe(Catalog.hiddenPool[(dayIndex(AT) + 1) % 10].id)
  })

  test("every referenced event type is declared", () => {
    const types = new Set(Catalog.eventTypes())
    for (const def of Catalog.all) expect(types.has(def.event)).toBe(true)
    expect(types.size).toBeGreaterThan(20)
  })
})

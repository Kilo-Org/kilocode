import { describe, expect, test } from "bun:test"
import { dayIndex, dayKey, hour, monthIndex, monthKey, prevDay, weekday } from "@/kilocode/quest/kst"

// 2026-12-01 00:30 KST == 2026-11-30 15:30 UTC
const KST_DEC1_MIDNIGHT = Date.UTC(2026, 10, 30, 15, 30)
// 2026-11-30 23:59 KST == 2026-11-30 14:59 UTC
const KST_NOV30_LATE = Date.UTC(2026, 10, 30, 14, 59)

describe("kst", () => {
  test("dayKey respects the +09:00 boundary", () => {
    expect(dayKey(KST_DEC1_MIDNIGHT)).toBe("2026-12-01")
    expect(dayKey(KST_NOV30_LATE)).toBe("2026-11-30")
  })

  test("monthKey respects the +09:00 boundary", () => {
    expect(monthKey(KST_DEC1_MIDNIGHT)).toBe("2026-12")
    expect(monthKey(KST_NOV30_LATE)).toBe("2026-11")
  })

  test("hour and weekday are KST-local", () => {
    expect(hour(KST_DEC1_MIDNIGHT)).toBe(0)
    expect(weekday(KST_DEC1_MIDNIGHT)).toBe(2) // Tuesday
    expect(hour(Date.UTC(2026, 11, 5, 12, 0))).toBe(21) // 12:00 UTC == 21:00 KST
    expect(weekday(Date.UTC(2026, 11, 6))).toBe(0) // 2026-12-06 is Sunday
  })

  test("monthIndex and dayIndex are monotonic", () => {
    expect(monthIndex(KST_DEC1_MIDNIGHT)).toBe(2026 * 12 + 11)
    expect(dayIndex(KST_DEC1_MIDNIGHT) + 1).toBe(dayIndex(KST_DEC1_MIDNIGHT + 86_400_000))
  })

  test("prevDay crosses month and year boundaries", () => {
    expect(prevDay("2026-12-01")).toBe("2026-11-30")
    expect(prevDay("2027-01-01")).toBe("2026-12-31")
    expect(prevDay("2027-03-01")).toBe("2027-02-28")
  })
})

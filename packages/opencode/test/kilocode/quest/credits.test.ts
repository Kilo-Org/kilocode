import { describe, expect, test } from "bun:test"
import { CHECKIN_CAP_CENTS, CHECKIN_CENTS, CHECKIN_TTL_MS, STARTER_CENTS, fmt, openCredits } from "@/kilocode/quest/credits"
import { memoryStore } from "@/kilocode/quest/store"

const DAY = 86_400_000

function clock(start: number) {
  let at = start
  return { now: () => at, tick: (ms: number) => (at += ms) }
}

describe("credits", () => {
  test("fmt renders dollar amounts from cents", () => {
    expect(fmt(500)).toBe("$5.00")
    expect(fmt(10)).toBe("$0.10")
    expect(fmt(0)).toBe("$0.00")
    expect(fmt(-25)).toBe("-$0.25")
  })

  test("starter credit is granted exactly once", async () => {
    const store = memoryStore()
    const credits = openCredits({ store, user: "u", now: () => 0 })
    const first = await credits.grantStarter()
    const second = await credits.grantStarter()
    expect(first.granted).toBe(true)
    expect(second.granted).toBe(false)
    const status = await credits.status()
    expect(status.balance).toBe(STARTER_CENTS)
    expect(status.starter).toBe(true)
  })

  test("daily check-in is idempotent per KST day and accrues streaks", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const credits = openCredits({ store: memoryStore(), user: "u", now: clock1.now })
    const d1 = await credits.checkin()
    expect(d1.duplicate).toBe(false)
    expect(d1.cents).toBe(CHECKIN_CENTS)
    expect(d1.streak).toBe(1)
    const dup = await credits.checkin()
    expect(dup.duplicate).toBe(true)
    clock1.tick(DAY)
    const d2 = await credits.checkin()
    expect(d2.streak).toBe(2)
    clock1.tick(2 * DAY)
    const d4 = await credits.checkin()
    expect(d4.streak).toBe(1) // gap resets the streak
    const balance = (await credits.status()).balance
    expect(balance).toBe(3 * CHECKIN_CENTS)
  })

  test("check-in pool never exceeds the $3.00 cap and streak markers persist", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const credits = openCredits({ store: memoryStore(), user: "u", now: clock1.now })
    let last = await credits.checkin()
    let peak = 0
    for (let i = 0; i < 44; i++) {
      clock1.tick(DAY)
      last = await credits.checkin()
      peak = Math.max(peak, (await credits.status()).checkinPool)
    }
    // 30 grants x $0.10 fill the cap exactly on day 30; afterwards expiry frees
    // one grant per day, so the pool oscillates just under the cap — never over.
    expect(peak).toBeLessThanOrEqual(CHECKIN_CAP_CENTS)
    expect(peak).toBe(CHECKIN_CAP_CENTS)
    expect(last.cents).toBe(CHECKIN_CENTS)
    expect(last.streak).toBe(45)
    expect((await credits.status()).todayDone).toBe(true)
  })

  test("7-day streak grants a 60 minute Kilo-Pro pass", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const credits = openCredits({ store: memoryStore(), user: "u", now: clock1.now })
    let passGranted = false
    for (let i = 0; i < 7; i++) {
      clock1.tick(i == 0 ? 0 : DAY)
      const out = await credits.checkin()
      passGranted = out.passGranted
    }
    expect(passGranted).toBe(true)
    const pass = (await credits.status()).pass
    expect(pass?.minutes).toBe(60)
  })

  test("check-in credits expire after 30 days", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const credits = openCredits({ store: memoryStore(), user: "u", now: clock1.now })
    await credits.checkin()
    expect((await credits.status()).balance).toBe(CHECKIN_CENTS)
    clock1.tick(CHECKIN_TTL_MS + DAY)
    const status = await credits.status()
    expect(status.balance).toBe(0)
    expect(status.checkinPool).toBe(0)
  })

  test("promo codes honor validity window, per-user uniqueness, and first-N limit", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const store = memoryStore()
    const def = { cents: 200, startsAt: 0, endsAt: clock1.now() + 10 * DAY, max: 2 }
    const alice = openCredits({ store, user: "alice", now: clock1.now })
    expect(await alice.redeem("WINTER", def)).toEqual({ ok: true, cents: 200 })
    expect(await alice.redeem("WINTER", def)).toEqual({ ok: false, why: "dupe" })
    const bob = openCredits({ store, user: "bob", now: clock1.now })
    expect(await bob.redeem("WINTER", def)).toEqual({ ok: true, cents: 200 })
    const carol = openCredits({ store, user: "carol", now: clock1.now })
    expect(await carol.redeem("WINTER", def)).toEqual({ ok: false, why: "limit" })
    clock1.tick(11 * DAY)
    expect(await carol.redeem("WINTER", def)).toEqual({ ok: false, why: "expired" })
  })

  test("spend drains the expiring check-in pool before earned credit", async () => {
    const clock1 = clock(Date.UTC(2026, 11, 1, 0, 0))
    const credits = openCredits({ store: memoryStore(), user: "u", now: clock1.now })
    await credits.grant(1000, "quest")
    await credits.checkin()
    const out = await credits.spend(15, "test")
    expect(out.ok).toBe(true)
    // $0.10 check-in pool fully drained, remaining $0.05 from earned
    const status = await credits.status()
    expect(status.checkinPool).toBe(0)
    expect(status.earned).toBe(1000 - 5)
    expect(out.balance).toBe(995)
    const deny = await credits.spend(999_999, "nope")
    expect(deny.ok).toBe(false)
  })
})

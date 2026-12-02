import { dayKey, prevDay } from "./kst"
import type { PromoDef, Store } from "./types"

export const STARTER_CENTS = 500
export const CHECKIN_CENTS = 10
export const CHECKIN_CAP_CENTS = 300
export const CHECKIN_TTL_MS = 30 * 86_400_000
export const STREAK_PASS_MINUTES = 60
export const STREAK_EVERY = 7

type Grant = { granted: number; expiresAt: number }
type State = {
  starter: boolean
  earned: number
  days: Record<string, true>
  pool: Record<string, Grant>
  lastDay: string
  streak: number
  passes: Record<string, { minutes: number; at: number }>
  ledger: { at: number; cents: number; reason: string }[]
}

const empty = (): State => ({
  starter: false,
  earned: 0,
  days: {},
  pool: {},
  lastDay: "",
  streak: 0,
  passes: {},
  ledger: [],
})

export function fmt(cents: number): string {
  const sign = cents < 0 ? "-" : ""
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`
}

type Status = {
  balance: number
  earned: number
  checkinPool: number
  starter: boolean
  streak: number
  todayDone: boolean
  pass: { minutes: number; endsAt: number } | null
}

type CheckinResult =
  | { duplicate: false; cents: number; streak: number; passGranted: boolean; balance: number }
  | { duplicate: true; cents: 0; streak: number; passGranted: false; balance: number }

type RedeemResult = { ok: true; cents: number } | { ok: false; why: "invalid" | "expired" | "limit" | "dupe" }

type PromoCount = { count: number; users: Record<string, true> }

export function openCredits(opts: { store: Store; user: string; now: () => number }) {
  const { store, user, now } = opts
  const key = `credit:${user}`

  async function load(): Promise<State> {
    return (await store.get<State>(key)) ?? empty()
  }

  async function save(state: State) {
    await store.set(key, state)
  }

  function pool(state: State): number {
    const t = now()
    let sum = 0
    for (const grant of Object.values(state.pool)) {
      if (grant.expiresAt > t) sum += grant.granted
    }
    return sum
  }

  function balanceOf(state: State): number {
    return state.earned + pool(state)
  }

  function passOf(state: State): Status["pass"] {
    const t = now()
    for (const pass of Object.values(state.passes)) {
      const endsAt = pass.at + pass.minutes * 60_000
      if (endsAt > t) return { minutes: pass.minutes, endsAt }
    }
    return null
  }

  function statusSync(state: State): Status {
    const day = dayKey(now())
    const fresh = state.lastDay == day || state.lastDay == prevDay(day) ? state.streak : 0
    return {
      balance: balanceOf(state),
      earned: state.earned,
      checkinPool: pool(state),
      starter: state.starter,
      streak: fresh,
      todayDone: state.days[day] != null,
      pass: passOf(state),
    }
  }

  async function status(): Promise<Status> {
    return statusSync(await load())
  }

  async function ledger() {
    return (await load()).ledger.slice().reverse()
  }

  async function grantStarter() {
    const state = await load()
    if (state.starter) return { granted: false, balance: balanceOf(state) }
    state.starter = true
    state.earned += STARTER_CENTS
    state.ledger.push({ at: now(), cents: STARTER_CENTS, reason: "starter" })
    await save(state)
    return { granted: true, balance: balanceOf(state) }
  }

  async function grant(cents: number, reason: string) {
    if (cents == 0) return balanceOf(await load())
    const state = await load()
    state.earned += cents
    state.ledger.push({ at: now(), cents, reason })
    await save(state)
    return balanceOf(state)
  }

  async function grantPass(key: string, days: number) {
    const state = await load()
    state.passes[key] = { minutes: days * 24 * 60, at: now() }
    await save(state)
  }

  async function checkin(): Promise<CheckinResult> {
    const state = await load()
    const day = dayKey(now())
    if (state.days[day] != null) {
      return { duplicate: true, cents: 0, streak: state.streak, passGranted: false, balance: balanceOf(state) }
    }
    const streak = state.lastDay == prevDay(day) ? state.streak + 1 : 1
    const room = Math.max(0, CHECKIN_CAP_CENTS - pool(state))
    const cents = Math.min(CHECKIN_CENTS, room)
    state.days[day] = true
    if (cents > 0) state.pool[day] = { granted: cents, expiresAt: now() + CHECKIN_TTL_MS }
    state.lastDay = day
    state.streak = streak
    let passGranted = false
    if (streak % STREAK_EVERY == 0) {
      state.passes[`streak-${day}`] = { minutes: STREAK_PASS_MINUTES, at: now() }
      passGranted = true
    }
    if (cents > 0) state.ledger.push({ at: now(), cents, reason: `checkin:${day}` })
    await save(state)
    return { duplicate: false, cents, streak, passGranted, balance: balanceOf(state) }
  }

  async function redeem(code: string, def: PromoDef): Promise<RedeemResult> {
    const t = now()
    if (def.startsAt != null && t < def.startsAt) return { ok: false, why: "expired" }
    if (def.endsAt != null && t > def.endsAt) return { ok: false, why: "expired" }
    const promoKey = `promo:${code}`
    const promo = (await store.get<PromoCount>(promoKey)) ?? { count: 0, users: {} }
    if (def.max != null && promo.count >= def.max) return { ok: false, why: "limit" }
    if (promo.users[user]) return { ok: false, why: "dupe" }
    promo.count += 1
    promo.users[user] = true
    await store.set(promoKey, promo)
    await grant(def.cents, `promo:${code}`)
    return { ok: true, cents: def.cents }
  }

  async function spend(cents: number, reason: string): Promise<{ ok: boolean; balance: number }> {
    const state = await load()
    if (balanceOf(state) < cents) return { ok: false, balance: balanceOf(state) }
    let left = cents
    const t = now()
    const live = Object.entries(state.pool)
      .filter(([, grant]) => grant.expiresAt > t && grant.granted > 0)
      .sort((a, b) => a[1].expiresAt - b[1].expiresAt)
    for (const [day, grant] of live) {
      if (left == 0) break
      const take = Math.min(grant.granted, left)
      grant.granted -= take
      left -= take
      if (grant.granted == 0) delete state.pool[day]
    }
    state.earned -= left
    if (cents > 0) state.ledger.push({ at: t, cents: -cents, reason })
    await save(state)
    return { ok: true, balance: balanceOf(state) }
  }

  return { status, ledger, grantStarter, grant, grantPass, checkin, redeem, spend }
}

export type Credits = ReturnType<typeof openCredits>

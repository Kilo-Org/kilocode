import { allow, blank, pass, probe, trip, DEFAULT as BREAKER } from "./breaker"
import { DEFAULT as DOWNGRADE, evaluate } from "./downgrade"
import { check, record, TIERS } from "./limits"
import { fileStore } from "@/kilocode/quest/store"
import type { Store } from "@/kilocode/quest/types"
import type { Breaker, Check, Downgrade, Tier, TierName, Verdict } from "./types"

type State = {
  events: Record<string, number[]>
  breakers: Record<string, Breaker>
  downgrades: Record<string, Downgrade>
  seen: string[]
}

const SEEN_CAP = 1_000

const empty = (): State => ({ events: {}, breakers: {}, downgrades: {}, seen: [] })

export type OpenOpts = { store?: Store; dir?: string; user?: string; now?: () => number }

// The gateway keeps the rate-limit log, circuit breakers, and downgrade
// registry for one local user so anonymous quotas and provider health survive
// across processes.
export async function open(opts: OpenOpts = {}) {
  const now = opts.now ?? Date.now
  const dir = opts.dir
  if (opts.store == null && dir == null) throw new Error("open() needs a store or a dir")
  const store = opts.store ?? fileStore(dir!)

  const load = async () => (await store.get<State>("gateway")) ?? empty()
  const save = async (state: State) => store.set("gateway", state)

  function tierOf(name: TierName): Tier {
    const tier = TIERS[name]
    if (tier == null) throw new Error(`unknown gateway tier: ${name}`)
    return tier
  }

  // Read-only check: how a request would fare right now, without recording it.
  async function verdict(name: TierName, key: string): Promise<Verdict> {
    return check((await load()).events[`${name}:${key}`] ?? [], tierOf(name), now())
  }

  async function admit(input: { tier: TierName; key: string; idem?: string }): Promise<Verdict & { duplicate?: boolean }> {
    const state = await load()
    if (input.idem != null && state.seen.includes(input.idem)) {
      return { allowed: true, retryAfterMs: 0, remaining: 0, duplicate: true }
    }
    const tier = tierOf(input.tier)
    const slot = `${input.tier}:${input.key}`
    const result = check(state.events[slot] ?? [], tier, now())
    if (!result.allowed) return result
    state.events[slot] = record(state.events[slot] ?? [], now(), tier)
    if (input.idem != null) state.seen = [...state.seen, input.idem].slice(-SEEN_CAP)
    await save(state)
    return { allowed: true, retryAfterMs: 0, remaining: Math.max(0, result.remaining - 1) }
  }

  async function breaker(provider: string): Promise<Breaker> {
    return (await load()).breakers[provider] ?? blank(provider)
  }

  // Consume a circuit slot before calling a provider.
  async function enter(provider: string): Promise<boolean> {
    const state = await load()
    const current = state.breakers[provider] ?? blank(provider)
    if (!allow(current, now(), BREAKER)) return false
    state.breakers[provider] = probe(current, now(), BREAKER)
    await save(state)
    return true
  }

  async function succeed(provider: string) {
    const state = await load()
    state.breakers[provider] = pass(state.breakers[provider] ?? blank(provider))
    await save(state)
  }

  async function fail(provider: string, err?: string) {
    const state = await load()
    state.breakers[provider] = trip(state.breakers[provider] ?? blank(provider), now(), BREAKER, err)
    await save(state)
  }

  async function breakers(): Promise<Breaker[]> {
    return Object.values((await load()).breakers)
  }

  // Feed a canary result; returns the updated downgrade record for the model.
  async function note(input: Check): Promise<Downgrade> {
    const state = await load()
    const next = evaluate(state.downgrades[input.model], input, DOWNGRADE)
    state.downgrades[input.model] = next
    await save(state)
    return next
  }

  async function downgraded(): Promise<Downgrade[]> {
    return Object.values((await load()).downgrades).filter((item) => item.active)
  }

  async function healthy(model: string): Promise<boolean> {
    const record = (await load()).downgrades[model]
    return record == null || !record.active
  }

  async function reset() {
    await save(empty())
  }

  return { now, verdict, admit, breaker, enter, succeed, fail, breakers, note, downgraded, healthy, reset }
}

export type Gateway = Awaited<ReturnType<typeof open>>

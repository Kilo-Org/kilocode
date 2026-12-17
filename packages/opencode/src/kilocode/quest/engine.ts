import { Catalog, periodOf } from "./catalog"
import { dayKey, hour, weekday } from "./kst"
import type { Completed, Def, EventData, Pred, QuestEvent, Row, Store } from "./types"

type Prog = { count: number; sum?: number; days?: Record<string, true> }
type State = {
  done: Record<string, { at: number }>
  prog: Record<string, Prog>
  pairs: Record<string, Record<string, number>>
}

const empty = (): State => ({ done: {}, prog: {}, pairs: {} })

function matched(data: EventData, preds: Pred[]): boolean {
  return preds.every((p) => {
    const raw = data[p.field]
    if (raw === undefined) return false
    if (typeof p.value === "number") {
      const num = Number(raw)
      if (!Number.isFinite(num)) return false
      switch (p.op) {
        case "==":
          return num == p.value
        case "!=":
          return num != p.value
        case ">":
          return num > p.value
        case ">=":
          return num >= p.value
        case "<":
          return num < p.value
        case "<=":
          return num <= p.value
      }
    }
    if (typeof raw !== typeof p.value) return false
    return p.op == "==" ? raw == p.value : p.op == "!=" ? raw != p.value : false
  })
}

export function openQuest(opts: { store: Store; user: string; now: () => number }) {
  const { store, user, now } = opts
  const key = `quest:${user}`

  async function load(): Promise<State> {
    return (await store.get<State>(key)) ?? empty()
  }

  function active(): Def[] {
    return Catalog.active(now())
  }

  function periodKey(def: Def, at: number): string {
    return `${def.id}|${periodOf(def, at)}`
  }

  async function record(event: QuestEvent): Promise<Completed[]> {
    const at = event.at
    const day = dayKey(at)
    const effective: EventData = { ...event.data, hour: hour(at), weekday: weekday(at) }
    const state = await load()
    const dayPairs = state.pairs[day] ?? {}
    const completed: Completed[] = []

    for (const def of active()) {
      if (def.event != event.type) continue
      const pk = periodKey(def, at)
      if (state.done[pk] != null) continue
      if (def.preds && !matched(effective, def.preds)) continue
      if (def.after) {
        const pairAt = dayPairs[def.after]
        if (pairAt == null) continue
        if (def.withinMs != null && at - pairAt > def.withinMs) continue
      }
      const goal = def.goal ?? 1
      let reached: number
      let prog: Prog
      if (def.dailyStreak) {
        prog = (state.prog[pk] ??= { count: 0 })
        prog.days ??= {}
        prog.days[day] = true
        reached = Object.keys(prog.days).length
      } else if (def.sum) {
        const add = Number(effective[def.sum])
        if (!Number.isFinite(add)) continue
        prog = (state.prog[pk] ??= { count: 0 })
        prog.sum = (prog.sum ?? 0) + add
        reached = prog.sum
      } else {
        prog = (state.prog[pk] ??= { count: 0 })
        reached = ++prog.count
      }
      if (reached >= goal) {
        state.done[pk] = { at }
        completed.push({ def, period: periodOf(def, at), at })
      }
    }

    // Pairs update after matching so a single event can never pair with itself.
    dayPairs[event.type] = at
    state.pairs = { [day]: dayPairs }
    await store.set(key, state)
    return completed
  }

  async function snapshot(): Promise<Row[]> {
    const state = await load()
    const at = now()
    return active().map((def) => {
      const pk = periodKey(def, at)
      const prog = state.prog[pk]
      const goal = def.goal ?? 1
      const count = def.dailyStreak
        ? Object.keys(prog?.days ?? {}).length
        : def.sum
          ? (prog?.sum ?? 0)
          : (prog?.count ?? 0)
      return { def, period: periodOf(def, at), done: state.done[pk] != null, count, goal }
    })
  }

  return { record, snapshot, active }
}

export type Quest = ReturnType<typeof openQuest>

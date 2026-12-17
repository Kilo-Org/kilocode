export type Racer<T> = { id: string; start: (signal: AbortSignal) => Promise<{ ttftMs: number; value: T }> }

export type RaceOutcome<T> = { id: string; ttftMs: number; value: T; losers: string[] }

// Speculative racing: fire the same request at several free providers at once,
// keep the first to produce a response, and abort the rest. `max` bounds how
// many run in parallel (two by default).
export async function race<T>(input: { racers: Racer<T>[]; max?: number; signal?: AbortSignal }): Promise<RaceOutcome<T>> {
  const picks = input.racers.slice(0, Math.max(1, input.max ?? 2))
  if (picks.length == 0) throw new Error("race needs at least one racer")
  const ctrl = new AbortController()
  const relay = () => ctrl.abort(input.signal?.reason)
  if (input.signal?.aborted) relay()
  else input.signal?.addEventListener("abort", relay, { once: true })
  try {
    const win = await Promise.any(
      picks.map(async (racer) => {
        const got = await racer.start(ctrl.signal)
        return { id: racer.id, ttftMs: got.ttftMs, value: got.value }
      }),
    )
    return { ...win, losers: picks.filter((racer) => racer.id != win.id).map((racer) => racer.id) }
  } finally {
    ctrl.abort()
    input.signal?.removeEventListener("abort", relay)
  }
}

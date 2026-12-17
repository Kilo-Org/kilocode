import type { Breaker, BreakerState } from "./types"

export type Config = { threshold: number; cooldownMs: number; halfOpenMax: number }

// Trip a provider after `threshold` consecutive failures, then let a couple of
// probe requests through after `cooldownMs` before trusting it again.
export const DEFAULT: Config = { threshold: 3, cooldownMs: 30_000, halfOpenMax: 1 }

export function blank(provider: string): Breaker {
  return { provider, failures: 0, openedAt: 0, trials: 0 }
}

export function state(breaker: Breaker, now: number, cfg: Config = DEFAULT): BreakerState {
  if (breaker.failures < cfg.threshold) return "closed"
  if (now - breaker.openedAt >= cfg.cooldownMs) return "half-open"
  return "open"
}

// Whether a request may be attempted. Open circuits refuse; a half-open circuit
// only admits up to `halfOpenMax` probes.
export function allow(breaker: Breaker, now: number, cfg: Config = DEFAULT): boolean {
  const current = state(breaker, now, cfg)
  if (current == "closed") return true
  if (current == "open") return false
  return breaker.trials < cfg.halfOpenMax
}

// Consume one half-open probe slot. A no-op while the circuit is closed or open.
export function probe(breaker: Breaker, now: number, cfg: Config = DEFAULT): Breaker {
  if (state(breaker, now, cfg) != "half-open") return breaker
  return { ...breaker, trials: breaker.trials + 1 }
}

// A success closes the circuit and clears the counters.
export function pass(breaker: Breaker): Breaker {
  return { ...breaker, failures: 0, openedAt: 0, trials: 0, lastError: undefined }
}

export function trip(breaker: Breaker, now: number, cfg: Config = DEFAULT, err?: string): Breaker {
  const failures = breaker.failures + 1
  return {
    ...breaker,
    failures,
    openedAt: failures >= cfg.threshold ? now : breaker.openedAt,
    trials: 0,
    lastError: err,
  }
}

// Exponential backoff (ms) for retry `attempt` (0-based), capped at `max`.
export function backoff(attempt: number, base = 500, max = 30_000): number {
  return Math.min(max, base * 2 ** Math.max(0, attempt))
}

// Honour a provider's Retry-After when present, otherwise fall back to backoff.
export function retryDelay(input: { retryAfterMs?: number; attempt: number; base?: number; max?: number }): number {
  const max = input.max ?? 30_000
  if (input.retryAfterMs != null && input.retryAfterMs >= 0) return Math.min(max, input.retryAfterMs)
  return backoff(input.attempt, input.base ?? 500, max)
}

export type TierName = "kilo-auto/free" | "kilo-auth-bot" | "kilo-pro" | "media"

export type Window = { spanMs: number; max: number }

// A routing tier bundles the rate-limit windows, an optional cooldown between
// calls, and the per-session budget an anonymous Kilobots run is allowed.
export type Tier = {
  name: TierName
  label: string
  windows: Window[]
  cooldownMs?: number
  budget?: { maxMs: number; maxSteps: number }
  free: boolean
}

export type Verdict =
  | { allowed: true; retryAfterMs: 0; remaining: number }
  | { allowed: false; retryAfterMs: number; reason: "window" | "cooldown" }

export type BreakerState = "closed" | "open" | "half-open"

export type Breaker = {
  provider: string
  failures: number
  openedAt: number
  trials: number
  lastError?: string
}

// A canary probe compares what a model claims to be (expect) against what the
// routing layer actually measured (got).
export type Check = { model: string; expect: string; got: string; at: number }

export type Downgrade = {
  model: string
  strikes: number
  expect: string
  got: string
  at: number
  active: boolean
}

import type { Tier, TierName, Verdict } from "./types"

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

// Routing tiers from the Kilo Gateway spec. Anonymous callers get the free
// pool with strict windows; the anonymous Kilobots taste adds a cooldown and a
// per-session budget; Kilo-Pro and media are not window-limited here.
export const TIERS: Record<TierName, Tier> = {
  "kilo-auto/free": {
    name: "kilo-auto/free",
    label: "Anonymous free models (kilo-auto/free)",
    windows: [
      { spanMs: HOUR, max: 30 },
      { spanMs: DAY, max: 100 },
    ],
    free: true,
  },
  "kilo-auth-bot": {
    name: "kilo-auth-bot",
    label: "Anonymous Kilobots taste (kilo-auth-bot)",
    windows: [{ spanMs: DAY, max: 3 }],
    cooldownMs: 10 * MINUTE,
    budget: { maxMs: 45_000, maxSteps: 10 },
    free: true,
  },
  "kilo-pro": {
    name: "kilo-pro",
    label: "Kilo-Pro (paid, priority routing)",
    windows: [],
    free: false,
  },
  media: {
    name: "media",
    label: "Generative media (fal.ai, Pollinations)",
    windows: [{ spanMs: HOUR, max: 60 }],
    free: false,
  },
}

// How long an event must be kept so a tier can still judge every window and its
// cooldown. Anything older can be pruned.
export function horizon(tier: Tier): number {
  return Math.max(tier.cooldownMs ?? 0, ...tier.windows.map((win) => win.spanMs), 0)
}

// Judge whether a request fits the tier's windows and cooldown. `events` is an
// ascending list of prior call timestamps for one key. `retryAfterMs` is how
// long to wait before the request would be allowed.
export function check(events: number[], tier: Tier, now: number): Verdict {
  const hot = events.filter((at) => at <= now)
  if (tier.cooldownMs != null) {
    const last = hot.at(-1)
    if (last != null && now - last < tier.cooldownMs) {
      return { allowed: false, retryAfterMs: last + tier.cooldownMs - now, reason: "cooldown" }
    }
  }
  let wait = 0
  let remaining = Number.POSITIVE_INFINITY
  for (const win of tier.windows) {
    const inWindow = hot.filter((at) => at > now - win.spanMs)
    const left = win.max - inWindow.length
    if (left <= 0) {
      const oldest = inWindow.at(0) ?? now
      wait = Math.max(wait, oldest + win.spanMs - now)
    }
    remaining = Math.min(remaining, Math.max(0, left))
  }
  if (wait > 0) return { allowed: false, retryAfterMs: wait, reason: "window" }
  return { allowed: true, retryAfterMs: 0, remaining }
}

// Append a call at `now` and drop events past the tier horizon so the stored
// log stays bounded.
export function record(events: number[], now: number, tier: Tier): number[] {
  const limit = horizon(tier)
  return [...events, now].filter((at) => at > now - limit)
}

import type { Check, Downgrade } from "./types"

export type Config = { strikes: number }

// A provider is flagged only after `strikes` consecutive canary mismatches, so a
// single flaky probe cannot silently evict a model from routing.
export const DEFAULT: Config = { strikes: 2 }

export function evaluate(prev: Downgrade | undefined, check: Check, cfg: Config = DEFAULT): Downgrade {
  const match = check.expect.length > 0 && check.got == check.expect
  if (match) {
    return { model: check.model, strikes: 0, expect: check.expect, got: check.got, at: check.at, active: false }
  }
  const strikes = (prev?.model == check.model ? prev.strikes : 0) + 1
  return {
    model: check.model,
    strikes,
    expect: check.expect,
    got: check.got,
    at: check.at,
    active: strikes >= cfg.strikes,
  }
}

import type { Winner } from "./types"

export const START_ELO = 1200
export const K_FACTOR = 32

// Standard Elo expectation for side A against side B.
export function expected(a: number, b: number): number {
  return 1 / (1 + Math.pow(10, (b - a) / 400))
}

export function scoreOf(winner: Winner): number {
  return winner == "A" ? 1 : winner == "B" ? 0 : 0.5
}

// Integer points side A gains; side B moves by the negation (zero-sum).
export function delta(a: number, b: number, scoreA: number, k = K_FACTOR): number {
  return Math.round(k * (scoreA - expected(a, b)))
}

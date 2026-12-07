export type Mode = "text" | "code" | "ui"

export type Winner = "A" | "B" | "tie"

export type Side = {
  model: string
  provider?: string
  ttftMs?: number
  render?: string
}

export type Battle = {
  id: string
  mode: Mode
  prompt: string
  at: number
  a: Side
  b: Side
  vote?: { winner: Winner; voter: string; at: number }
}

export type Rating = {
  model: string
  elo: number
  games: number
  wins: number
  losses: number
  ties: number
  lastAt: number
}

export type RankRow = {
  rank: number
  model: string
  elo: number
  games: number
  wins: number
  losses: number
  ties: number
  winRate: number
}

export type Stats = {
  battles: number
  votes: number
  models: number
  avgTtftMs: number
}

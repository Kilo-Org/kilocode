export type EventData = Record<string, string | number | boolean>

export type QuestEvent = {
  type: string
  at: number
  data?: EventData
}

export type Pred = {
  field: string
  op: "==" | "!=" | ">" | ">=" | "<" | "<="
  value: string | number | boolean
}

export type Reward = {
  cents: number
  xp: number
  badge?: string
  passDays?: number
}

export type Group = "ecosystem" | "cli" | "ui" | "backend" | "bots" | "monthly" | "hidden"

export type Period = "ever" | "month" | "day"

export type Def = {
  id: string
  title: string
  group: Group
  period: Period
  event: string
  goal?: number
  preds?: Pred[]
  after?: string
  withinMs?: number
  sum?: string
  dailyStreak?: boolean
  scale?: number
  reward: Reward
  hint?: string
}

export type Completed = {
  def: Def
  period: string
  at: number
}

export type Row = {
  def: Def
  period: string
  done: boolean
  count: number
  goal: number
}

export type Store = {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T): Promise<void>
}

export type PromoDef = {
  cents: number
  startsAt?: number
  endsAt?: number
  max?: number
}

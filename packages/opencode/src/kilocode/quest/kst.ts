const ZONE = "Asia/Seoul"

const day = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

function parts(at: number): { y: number; m: number; d: number } {
  const raw = day.formatToParts(at)
  const num = (kind: string) => Number(raw.find((p) => p.type === kind)?.value)
  return { y: num("year"), m: num("month"), d: num("day") }
}

export function dayKey(at: number): string {
  const { y, m, d } = parts(at)
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
}

export function monthKey(at: number): string {
  const { y, m } = parts(at)
  return `${y}-${String(m).padStart(2, "0")}`
}

export function monthIndex(at: number): number {
  const { y, m } = parts(at)
  return y * 12 + m - 1
}

export function dayIndex(at: number): number {
  const { y, m, d } = parts(at)
  return y * 372 + m * 31 + d
}

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE,
  hour: "2-digit",
  weekday: "short",
  hourCycle: "h23",
})

const WEEK = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>

export function hour(at: number): number {
  return Number(clock.formatToParts(at).find((p) => p.type === "hour")?.value)
}

export function weekday(at: number): number {
  const name = clock.formatToParts(at).find((p) => p.type === "weekday")?.value ?? "Sun"
  return WEEK[name] ?? 0
}

export function prevDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number)
  // UTC midnight of a KST calendar date is 09:00 KST the same day, so plain
  // day arithmetic on Date.UTC never crosses a KST date boundary.
  return dayKey(Date.UTC(y, m - 1, d) - 86_400_000)
}

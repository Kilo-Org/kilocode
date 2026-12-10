import { describe, expect, test } from "bun:test"
import { mkdtemp } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { handleList, handleNew, handleRank, handleShow, handleVote, renderRank } from "@/kilocode/cli/cmd/arena"

const T0 = Date.UTC(2026, 11, 1, 0, 0)

async function scratch() {
  return mkdtemp(path.join(tmpdir(), "kilo-arena-"))
}

function capture() {
  const lines: string[] = []
  return { out: (line: string) => lines.push(line), lines }
}

describe("arena commands", () => {
  test("new records a battle while list stays blind until voted", async () => {
    const dir = await scratch()
    const created = capture()
    await handleNew({ mode: "code", prompt: "fizzbuzz", a: "m/a", b: "m/b", dir, now: () => T0, out: created.out })
    expect(created.lines.join("\n")).toContain("Battle b0001 recorded")

    const listed = capture()
    await handleList({ dir, json: true, now: () => T0, out: listed.out })
    const result = JSON.parse(listed.lines.join(""))
    expect(result.battles).toHaveLength(1)
    expect(result.battles[0].id).toBe("b0001")
    expect(result.stats.battles).toBe(1)

    const blind = capture()
    await handleList({ dir, now: () => T0, out: blind.out })
    expect(blind.lines.join("\n")).toContain("••••")

    const revealed = capture()
    await handleList({ dir, reveal: true, now: () => T0, out: revealed.out })
    expect(revealed.lines.join("\n")).toContain("m/a")
  })

  test("new rejects an invalid mode", async () => {
    const dir = await scratch()
    const out = capture()
    await handleNew({ mode: "nope", prompt: "p", a: "m/a", b: "m/b", dir, now: () => T0, out: out.out })
    expect(process.exitCode).toBe(1)
    expect(out.lines.join("")).toContain("--mode must be")
    process.exitCode = 0
  })

  test("new surfaces a create error", async () => {
    const dir = await scratch()
    const out = capture()
    await handleNew({ mode: "text", prompt: "p", a: "m/x", b: "m/x", dir, now: () => T0, out: out.out })
    expect(process.exitCode).toBe(1)
    expect(out.lines.join("")).toContain("two different models")
    process.exitCode = 0
  })

  test("show reports a missing battle", async () => {
    const dir = await scratch()
    const out = capture()
    await handleShow({ id: "b9999", dir, now: () => T0, out: out.out })
    expect(process.exitCode).toBe(1)
    expect(out.lines.join("")).toContain("no battle")
    process.exitCode = 0
  })

  test("vote updates elo and is one-shot", async () => {
    const dir = await scratch()
    const questDir = await scratch()
    await handleNew({ mode: "text", prompt: "hi", a: "m/a", b: "m/b", dir, now: () => T0, out: capture().out })

    const voted = capture()
    await handleVote({ id: "b0001", winner: "A", dir, questDir, json: true, now: () => T0, out: voted.out })
    const result = JSON.parse(voted.lines.join(""))
    expect(result.ok).toBe(true)
    expect(result.deltas).toEqual({ a: 16, b: -16 })
    expect(result.a.elo).toBe(1216)
    expect(result.b.elo).toBe(1184)

    const again = capture()
    await handleVote({ id: "b0001", winner: "B", dir, questDir, now: () => T0, out: again.out })
    expect(again.lines.join("")).toContain("already voted")

    const bad = capture()
    await handleVote({ id: "b0001", winner: "Z", dir, questDir, now: () => T0, out: bad.out })
    expect(process.exitCode).toBe(1)
    expect(bad.lines.join("")).toContain("winner must be")
    process.exitCode = 0
  })

  test("rank lists the Elo leaderboard", async () => {
    const dir = await scratch()
    await handleNew({ mode: "text", prompt: "hi", a: "m/a", b: "m/b", dir, now: () => T0, out: capture().out })
    await handleVote({
      id: "b0001",
      winner: "A",
      dir,
      questDir: await scratch(),
      now: () => T0,
      out: capture().out,
    })

    const out = capture()
    await handleRank({ dir, json: true, now: () => T0, out: out.out })
    const result = JSON.parse(out.lines.join(""))
    expect(result.entries[0].model).toBe("m/a")
    expect(result.entries[0].elo).toBe(1216)
    expect(result.stats.votes).toBe(1)

    const text = renderRank([{ rank: 1, model: "m/a", elo: 1216, games: 1, wins: 1, losses: 0, ties: 0, winRate: 1 }])
    expect(text).toContain("m/a")
    expect(text).toContain("1216")
  })
})

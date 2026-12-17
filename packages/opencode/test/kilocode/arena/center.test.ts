import { describe, expect, test } from "bun:test"
import { open } from "@/kilocode/arena/center"
import { memoryStore } from "@/kilocode/quest/store"

const T0 = Date.UTC(2026, 10, 15, 0, 0)

describe("arena center", () => {
  test("create records battles and lists newest first", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    const first = await arena.create({
      mode: "code",
      prompt: "fizzbuzz",
      a: { model: "m/a", ttftMs: 300 },
      b: { model: "m/b", ttftMs: 420 },
    })
    expect(first.id).toBe("b0001")
    const second = await arena.create({
      mode: "ui",
      prompt: "landing page",
      a: { model: "m/c", render: "sha:1" },
      b: { model: "m/a" },
    })
    expect(second.id).toBe("b0002")
    const list = await arena.list()
    expect(list.map((battle) => battle.id)).toEqual(["b0002", "b0001"])
    expect((await arena.get("b0001"))?.a.ttftMs).toBe(300)
  })

  test("create rejects incomplete or duplicate battles", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    expect(arena.create({ mode: "code", prompt: "   ", a: { model: "x" }, b: { model: "y" } })).rejects.toThrow()
    expect(arena.create({ mode: "code", prompt: "p", a: { model: "x" }, b: { model: "x" } })).rejects.toThrow()
    expect(arena.create({ mode: "code", prompt: "p", a: { model: " " }, b: { model: "y" } })).rejects.toThrow()
  })

  test("vote moves elo zero-sum and is one-shot", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    const battle = await arena.create({ mode: "text", prompt: "hi", a: { model: "m/a" }, b: { model: "m/b" } })
    const result = await arena.vote({ id: battle.id, winner: "A", voter: "voter" })
    if (!result.ok) throw new Error("expected the first vote to succeed")
    expect(result.deltas).toEqual({ a: 16, b: -16 })
    expect(result.ratings.a.elo).toBe(1216)
    expect(result.ratings.b.elo).toBe(1184)
    expect(result.ratings.a.wins).toBe(1)
    expect(result.ratings.b.losses).toBe(1)

    const again = await arena.vote({ id: battle.id, winner: "B" })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.why).toBe("voted")
    expect((await arena.get(battle.id))?.vote?.winner).toBe("A")
  })

  test("vote reports a missing battle", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    const result = await arena.vote({ id: "b9999", winner: "A" })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.why).toBe("missing")
  })

  test("a tie splits the score and the leaderboard orders by elo", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    const first = await arena.create({ mode: "text", prompt: "one", a: { model: "m/a" }, b: { model: "m/b" } })
    const won = await arena.vote({ id: first.id, winner: "A" })
    if (!won.ok) throw new Error("expected vote to succeed")
    const second = await arena.create({ mode: "text", prompt: "two", a: { model: "m/a" }, b: { model: "m/c" } })
    const tied = await arena.vote({ id: second.id, winner: "tie" })
    if (!tied.ok) throw new Error("expected tie to succeed")
    expect(tied.ratings.a.ties).toBe(1)
    expect(tied.ratings.b.ties).toBe(1)

    const board = await arena.leaderboard()
    expect(board.map((row) => row.model)).toEqual(["m/a", "m/c", "m/b"])
    expect(board[0].elo).toBeGreaterThan(1200)
    expect((await arena.rankOf("m/b")).rank).toBe(3)
  })

  test("stats summarize battles, votes, models, and measured latency", async () => {
    const arena = await open({ store: memoryStore(), now: () => T0 })
    await arena.create({
      mode: "code",
      prompt: "a",
      a: { model: "m/a", ttftMs: 200 },
      b: { model: "m/b", ttftMs: 400 },
    })
    await arena.create({ mode: "text", prompt: "b", a: { model: "m/a" }, b: { model: "m/c" } })
    const stats = await arena.stats()
    expect(stats.battles).toBe(2)
    expect(stats.votes).toBe(0)
    expect(stats.models).toBe(3)
    expect(stats.avgTtftMs).toBe(300)
  })
})

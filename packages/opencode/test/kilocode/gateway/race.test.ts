import { describe, expect, test } from "bun:test"
import { race, type Racer } from "@/kilocode/gateway/race"

function timed(id: string, ms: number, onStart?: (id: string) => void, onAbort?: (id: string) => void): Racer<string> {
  return {
    id,
    start: (signal) => {
      onStart?.(id)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ ttftMs: ms, value: id }), ms)
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer)
            onAbort?.(id)
            reject(new Error("aborted"))
          },
          { once: true },
        )
      })
    },
  }
}

describe("gateway speculative racing", () => {
  test("the fastest racer wins and the rest are aborted", async () => {
    const aborted: string[] = []
    const out = await race({ racers: [timed("a", 30, undefined, (id) => aborted.push(id)), timed("b", 5)] })
    expect(out.id).toBe("b")
    expect(out.value).toBe("b")
    expect(out.losers).toEqual(["a"])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(aborted).toContain("a")
  })

  test("max bounds how many racers start", async () => {
    const started: string[] = []
    const out = await race({
      racers: [timed("a", 5, (id) => started.push(id)), timed("b", 10, (id) => started.push(id)), timed("c", 1)],
      max: 2,
    })
    expect(started).toEqual(["a", "b"])
    expect(out.id).toBe("a")
  })

  test("rejects when every racer fails", async () => {
    const bad: Racer<string>[] = [
      { id: "a", start: async () => { throw new Error("nope") } },
      { id: "b", start: async () => { throw new Error("nope") } },
    ]
    await expect(race({ racers: bad })).rejects.toThrow()
  })

  test("needs at least one racer", async () => {
    await expect(race({ racers: [] })).rejects.toThrow("at least one racer")
  })
})

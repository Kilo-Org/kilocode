import { describe, expect, test } from "bun:test"
import { mkdtemp } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { handle as handleCheckin } from "@/kilocode/cli/cmd/checkin"
import { handle as handleRank, render as renderRank } from "@/kilocode/cli/cmd/rank"
import { handle as handlePromo } from "@/kilocode/cli/cmd/promo"
import { handle as handleQuest, handleLog, render } from "@/kilocode/cli/cmd/quest"
import { open } from "@/kilocode/quest/center"

const T0 = Date.UTC(2026, 11, 1, 0, 0)

async function scratch() {
  return mkdtemp(path.join(tmpdir(), "kilo-quest-"))
}

function capture() {
  const lines: string[] = []
  return { out: (line: string) => lines.push(line), lines }
}

describe("quest commands", () => {
  test("quest log completes a quest and quest --json reports the state", async () => {
    const dir = await scratch()
    const logged = capture()
    await handleLog({ type: "DEPLOY_SUCCESS", dir, json: true, now: () => T0, out: logged.out })
    const result = JSON.parse(logged.lines.join(""))
    expect(result.completed.map((item: { id: string }) => item.id)).toContain("first-fullstack-launch")
    expect(result.balanceCents).toBe(30)

    const listed = capture()
    await handleQuest({ dir, json: true, now: () => T0, out: listed.out })
    const state = JSON.parse(listed.lines.join(""))
    expect(state.status.balance).toBe(30)
    expect(state.quests).toHaveLength(49)
    expect(state.quests.filter((q: { group: string }) => q.group == "hidden")).toHaveLength(1)
    expect(state.quests.find((q: { id: string }) => q.id == "first-fullstack-launch").done).toBe(true)
  })

  test("quest log rejects unknown event types", async () => {
    const dir = await scratch()
    const out = capture()
    await handleLog({ type: "NOT_A_REAL_EVENT", dir, now: () => T0, out: out.out })
    expect(process.exitCode).toBe(1)
    expect(out.lines.join("")).toContain("unknown event type")
    process.exitCode = 0
  })

  test("render draws groups, bars, and the hidden hint without leaking the condition", async () => {
    const center = await open({ dir: await scratch(), user: "u", now: () => T0 })
    const rows = await center.quest.snapshot()
    const text = render(rows)
    expect(text).toContain("Daily Hidden Mission")
    expect(text).toContain("hint:")
    expect(text).toContain("Terminal")
    const hidden = rows.find((row) => row.def.group == "hidden")!
    expect(text).toContain(`${hidden.def.title} [???]`)
  })

  test("checkin grants starter credit and daily reward", async () => {
    const dir = await scratch()
    const out = capture()
    await handleCheckin({ dir, json: true, now: () => T0, out: out.out })
    const result = JSON.parse(out.lines.join(""))
    expect(result.starterGranted).toBe(true)
    expect(result.cents).toBe(10)
    expect(result.streak).toBe(1)
    expect(result.balanceCents).toBe(510)
    const repeat = capture()
    await handleCheckin({ dir, json: true, now: () => T0, out: repeat.out })
    expect(JSON.parse(repeat.lines.join("")).duplicate).toBe(true)
  })

  test("rank lists standings and settle output", async () => {
    const dir = await scratch()
    const center = await open({ dir, user: "me", now: () => T0 })
    await center.ranking.gain("me", 42, "2026-12")
    await center.ranking.gain("rival", 7, "2026-12")
    const out = capture()
    await handleRank({ dir, user: "me", json: true, mine: true, now: () => T0, out: out.out })
    const result = JSON.parse(out.lines.join(""))
    expect(result.entries[0].user).toBe("me")
    expect(result.entries[0].xp).toBe(42)
    expect(result.rank).toBe(1)
    const text = renderRank(
      [
        { rank: 1, user: "me", xp: 42 },
        { rank: 2, user: "rival", xp: 7, cents: 1500, badge: "grand-architect" },
      ],
      "me",
    )
    expect(text).toContain("grand-architect")
    expect(text).toContain("$15.00")
  })

  test("promo redeems catalog codes and rejects unknown ones", async () => {
    const dir = await scratch()
    const catalog = { "KILO-WINTER": { cents: 25, max: 1 } }
    const out = capture()
    await handlePromo({ code: "KILO-WINTER", catalog, dir, now: () => T0, out: out.out })
    expect(out.lines.join("")).toContain("redeemed")
    const status = await open({ dir, user: "local", now: () => T0 })
    expect((await status.credits.status()).balance).toBe(25)
    const bad = capture()
    await handlePromo({ code: "NOPE", catalog, dir, now: () => T0, out: bad.out })
    expect(process.exitCode).toBe(1)
    expect(bad.lines.join("")).toContain("unknown promo code")
    process.exitCode = 0
  })
})

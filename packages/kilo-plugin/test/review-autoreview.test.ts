import type { Context } from "@opencode/plugin/effect/plugin"
import type { FileDiff } from "@opencode/schema/file-diff"
import { describe, expect, test } from "bun:test"
import { Effect, type Schema } from "effect"
import {
  createAutoReviewTracker,
  generateAutoReviewPrompt,
  parseAutoReviewArgs,
  readAutoReviewEnabled,
  writeAutoReviewEnabled,
} from "../src/review/autoreview"
import { buildDeterministicGraph } from "../src/review/graph"
import type { Scope } from "../src/review/scope"

function memoryStorage(): Context["storage"] {
  const map = new Map<string, Schema.Json>()
  return {
    get: (key) => Effect.sync(() => map.get(key)),
    set: (key, value) =>
      Effect.sync(() => {
        map.set(key, value)
      }),
    remove: (key) =>
      Effect.sync(() => {
        map.delete(key)
      }),
    scan: () => Effect.succeed({ entries: [], truncated: false }),
  }
}

describe("review /autoreview (Track 2 opt-in agent-in-the-loop)", () => {
  test("parseAutoReviewArgs parses --enable, --disable, --status, --help, and unknown options", () => {
    expect(parseAutoReviewArgs("--enable")).toEqual({ kind: "enable" })
    expect(parseAutoReviewArgs("--disable")).toEqual({ kind: "disable" })
    expect(parseAutoReviewArgs("--status")).toEqual({ kind: "status" })
    expect(parseAutoReviewArgs("")).toEqual({ kind: "status" })
    expect(parseAutoReviewArgs("--help")).toEqual({ kind: "help" })
    expect(parseAutoReviewArgs("--bogus")).toEqual({ kind: "help", error: "Unknown /autoreview option: --bogus" })
  })

  test("readAutoReviewEnabled / writeAutoReviewEnabled persists opt-in flag in ctx.storage", async () => {
    const storage = memoryStorage()
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(false)
    await Effect.runPromise(writeAutoReviewEnabled(storage, true))
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(true)
    await Effect.runPromise(writeAutoReviewEnabled(storage, false))
    expect(await Effect.runPromise(readAutoReviewEnabled(storage))).toBe(false)
  })

  test("createAutoReviewTracker enforces busy->idle transitions, skips unchanged diffs, caps at 2 cycles, and resets on new human prompt", () => {
    const tracker = createAutoReviewTracker(2)
    const sid = "ses_1"

    // Idle without prior busy is ignored
    expect(tracker.consumeIdleAfterBusy(sid)).toBe(false)

    // Turn 1: busy -> idle with hash_a runs cycle 1
    tracker.markBusy(sid)
    expect(tracker.consumeIdleAfterBusy(sid)).toBe(true)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_a", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "run",
      cycle: 1,
    })
    tracker.beginCycle(sid, "hash_a")
    // In-flight skips overlapping triggers
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_b", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "skip",
      reason: "in-flight",
    })
    tracker.finishCycle(sid)

    // Unchanged hash after review (no edits made -> APPROVE) skips cleanly (no infinite loop!)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_a", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "skip",
      reason: "unchanged",
    })

    // Agent fixed findings -> new hash_b runs cycle 2
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_b", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "run",
      cycle: 2,
    })
    tracker.beginCycle(sid, "hash_b")
    tracker.finishCycle(sid)

    // Third change within same user turn hits the hard cap (2/2)
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_c", latestUserPromptId: "msg_u1" })).toEqual({
      kind: "limit-reached",
      cycles: 2,
    })

    // Fresh human prompt resets the cycle budget back to cycle 1
    expect(tracker.evaluate({ sessionID: sid, contentHash: "hash_c", latestUserPromptId: "msg_u2" })).toEqual({
      kind: "run",
      cycle: 1,
    })
  })

  test("generateAutoReviewPrompt embeds ChangeGraph, reviewId, structured tools, and autonomous CRITICAL/WARNING fix directive", () => {
    const patches: FileDiff.Info[] = [
      {
        file: "src/auth.ts",
        patch: "--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1,1 +1,1 @@\n-export const strict = false\n+export const strict = true\n",
        additions: 1,
        deletions: 1,
        status: "modified",
      },
    ]
    const graph = buildDeterministicGraph({ patches })
    const scope: Scope = {
      target: "uncommitted",
      files: [{ file: "src/auth.ts", additions: 1, deletions: 1, status: "modified" }],
      size: { lines: 120, files: 1, tier: "medium" },
      patches,
    }

    const prompt = generateAutoReviewPrompt({ scope, graph, reviewId: "rev_abc123", cycle: 1 })
    expect(prompt).toContain("AUTONOMOUS AUTO-REVIEW CYCLE 1/2")
    expect(prompt).toContain("Do NOT call the question tool.")
    expect(prompt).toContain("CRITICAL and WARNING")
    expect(prompt).toContain("reviewId=rev_abc123")
    expect(prompt).toContain("review_submit_batch")
    expect(prompt).toContain("review_get_results")
  })
})

import { expect, test } from "bun:test"
import { SessionID } from "@opencode/schema/session-id"
import { DateTime } from "effect"
import { expiredTrees } from "../src/retention"

const row = (name: string, updated: number, parent?: string) => ({
  id: SessionID.make(`ses_${name}`),
  parentID: parent ? SessionID.make(`ses_${parent}`) : undefined,
  time: { updated: DateTime.makeUnsafe(updated) },
})

test("expiry covers entire trees, including nested children and age-boundary rows", () => {
  const rows = [
    row("old", 3),
    row("child", 2, "old"),
    row("nested", 1, "child"),
    row("resumed", 4),
    row("oldChild", 1, "resumed"),
    row("parent", 1),
    row("freshChild", 4, "parent"),
  ]
  expect(expiredTrees(rows, 3)).toEqual([[rows[2]!.id, rows[1]!.id, rows[0]!.id]])
})

test("keeps cycles and evaluates orphaned subtrees by their own activity", () => {
  const rows = [row("a", 1, "b"), row("b", 1, "a"), row("orphan", 1, "gone")]
  expect(expiredTrees(rows, 3)).toEqual([[rows[2]!.id]])
})

test("a fresh v2 fork protects its source; expired forks and children are removed before their source", () => {
  const source = row("source", 1)
  const fork = { ...row("fork", 4), fork: { sessionID: source.id } }
  const child = row("child", 2, "fork")
  expect(expiredTrees([source, fork, child], 3)).toEqual([])
  expect(expiredTrees([source, fork, child], 4)).toEqual([[child.id, fork.id, source.id]])
})

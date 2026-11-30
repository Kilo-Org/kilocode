import { describe, expect, test } from "bun:test"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { Vcs } from "@opencode/schema/vcs"
import { resolveScope } from "../src/review/scope"

const changed: Vcs.FileStatus = { file: "src/a.ts", additions: 3, deletions: 1, status: "modified" }
const commit: FileDiff.Info = { file: "src/b.ts", patch: "", additions: 5, deletions: 0, status: "added" }
const base: Vcs.Base = { name: "v2", ref: "origin/v2", source: "reflog" }
const info = (current?: string): Vcs.Info => ({ provider: "git", branch: { current, default: "v2" } })

describe("resolveScope", () => {
  test("no VCS provider has no repository", () => {
    expect(resolveScope({ info: { branch: {} }, status: [], base: null })).toEqual({ kind: "no-repository" })
  })

  test("uncommitted work wins over commits on the branch", () => {
    expect(resolveScope({ info: info("feature"), status: [changed], base, committed: [commit] })).toEqual({
      kind: "uncommitted",
      files: [changed],
    })
  })

  test("a clean branch with commits since its base reviews the branch", () => {
    expect(resolveScope({ info: info("feature"), status: [], base, committed: [commit] })).toEqual({
      kind: "branch",
      branch: "feature",
      base,
      files: [commit],
    })
  })

  test("a clean branch without commits since its base is empty", () => {
    expect(resolveScope({ info: info("feature"), status: [], base, committed: [] })).toEqual({
      kind: "empty",
      branch: "feature",
    })
  })

  test("a clean branch with no known base reviews the latest commit", () => {
    expect(resolveScope({ info: info("feature"), status: [], base: null })).toEqual({
      kind: "commit",
      branch: "feature",
    })
  })

  test("a detached HEAD reviews the latest commit", () => {
    expect(resolveScope({ info: info(undefined), status: [], base })).toEqual({ kind: "commit", branch: undefined })
  })
})

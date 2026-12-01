import { describe, expect, test } from "bun:test"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { Vcs } from "@opencode/schema/vcs"
import { resolveScope, type Base, type Scope } from "../src/review/scope"

const changed: Vcs.FileStatus = { file: "src/a.ts", additions: 3, deletions: 1, status: "modified" }
const commit: FileDiff.Info = { file: "src/b.ts", patch: "", additions: 5, deletions: 0, status: "added" }
const base: Base = { ref: "origin/v2", source: "reflog" }
const info = (current?: string): Vcs.Info => ({ provider: "git", branch: { current, default: "v2" } })
const files = (count: number, lines: number) =>
  Array.from({ length: count }, (_, index) => ({ ...changed, file: `f${index}`, additions: lines, deletions: 0 }))
const diverged = (target: "branch" | "worktree", diff: FileDiff.Info[], from: Base = base): Scope => ({
  target,
  branch: "feature",
  base: from,
  files: diff,
  size: { lines: diff.reduce((sum, file) => sum + file.additions + file.deletions, 0), files: diff.length, tier: "small" },
  patches: diff,
})

describe("resolveScope inferred from the repository", () => {
  test("no VCS provider has no repository", () => {
    expect(resolveScope({ info: { branch: {} }, status: [], base: null })).toEqual({ target: "no-repository" })
  })

  test("uncommitted work wins over commits on the branch", () => {
    expect(resolveScope({ info: info("feature"), status: [changed], base, branchDiff: [commit] })).toEqual({
      target: "uncommitted",
      files: [changed],
      size: { lines: 4, files: 1, tier: "small" },
    })
  })

  test("a PR base covers published and local commits without overriding explicit targets", () => {
    const repository = {
      upstream: "fork/feature",
      ahead: 2,
      behind: 0,
      pullRequest: {
        number: 42,
        base: "release/2",
        url: "https://github.com/base/project/pull/42",
        head: "published",
        localHead: "local",
        localBase: "published",
        baseRef: "release-oid",
      },
    }
    const prBase: Base = { ref: "release-oid", source: "pull-request" }
    const input = { info: info("feature"), status: [], base: prBase, branchDiff: [commit], context: repository }
    expect(resolveScope(input)).toEqual({ target: "pull-request-local", ref: repository.pullRequest.url, head: "published", localBase: "published" })
    expect(resolveScope({ ...input, context: { ...repository, pullRequest: { ...repository.pullRequest, localHead: "published" } } })).toEqual(diverged("branch", [commit], prBase))
    expect(resolveScope({ ...input, status: [changed] })).toMatchObject({ target: "uncommitted" })
    expect(resolveScope({ ...input, target: { kind: "commit", ref: "abc1234" } })).toEqual({ target: "commit", ref: "abc1234" })
    expect(resolveScope({ ...input, target: { kind: "branch" }, base })).toEqual(diverged("branch", [commit]))
    expect(resolveScope({ ...input, visible: "nested" })).toMatchObject({ target: "branch", visible: "nested" })
    expect(resolveScope({ ...input, info: info(undefined) })).toEqual({ target: "commit", ref: "HEAD" })
  })

  test("a divergent PR or an unavailable PR base keeps published and local changes as separate targets", () => {
    const pr = { number: 42, base: "release", url: "https://github.com/base/project/pull/42", head: "published", localHead: "local", localBase: "common" }
    const input = { info: info("feature"), status: [], base, context: { pullRequest: pr } }
    expect(resolveScope(input)).toEqual({ target: "pull-request-local", ref: pr.url, head: pr.head, localBase: pr.localBase })
    expect(resolveScope({ ...input, context: { pullRequest: { ...pr, localHead: pr.head } } })).toEqual({ target: "pull-request", ref: pr.url })
    expect(resolveScope({ ...input, context: { pullRequest: { ...pr, localBase: undefined } } })).toMatchObject({ target: "unavailable" })
  })

  test("a clean branch with commits since its base reviews the branch", () => {
    expect(resolveScope({ info: info("feature"), status: [], base, branchDiff: [commit] })).toEqual(
      diverged("branch", [commit]),
    )
  })

  test("a clean branch without commits since its base is empty", () => {
    expect(resolveScope({ info: info("feature"), status: [], base, branchDiff: [] })).toEqual({ target: "empty" })
  })

  test("a clean branch whose base diff failed, or with no known base, reviews the latest commit", () => {
    expect(resolveScope({ info: info("feature"), status: [], base })).toEqual({ target: "commit", ref: "HEAD" })
    expect(resolveScope({ info: info("feature"), status: [], base: null })).toEqual({ target: "commit", ref: "HEAD" })
  })

  test("a detached HEAD reviews the latest commit", () => {
    expect(resolveScope({ info: info(undefined), status: [], base, branchDiff: [commit] })).toEqual({
      target: "commit",
      ref: "HEAD",
    })
  })

  test("size tiers: small under 100 lines in at most 3 files, large over 300 lines or 10 files", () => {
    const tier = (status: Vcs.FileStatus[]) => resolveScope({ info: info("feature"), status, base: null })
    expect(tier(files(3, 33))).toMatchObject({ size: { lines: 99, files: 3, tier: "small" } })
    expect(tier(files(1, 100))).toMatchObject({ size: { tier: "medium" } })
    expect(tier(files(4, 10))).toMatchObject({ size: { tier: "medium" } })
    expect(tier(files(3, 100))).toMatchObject({ size: { lines: 300, tier: "medium" } })
    expect(tier(files(2, 200))).toMatchObject({ size: { tier: "large" } })
    expect(tier(files(11, 1))).toMatchObject({ size: { files: 11, tier: "large" } })
  })
})

describe("resolveScope with staged and unstaged changes to one file", () => {
  const working: FileDiff.Info = { ...changed, patch: "@@ -1 +1 @@\n-a\n+b" }
  const dirty = { info: info("feature"), status: [changed], base: null, working: [working] }

  test("the net patch is inlined only when no file is split", () => {
    expect(resolveScope({ ...dirty, split: [] })).toMatchObject({ patches: [working] })
    const split = resolveScope({ ...dirty, split: [changed.file] })
    expect(split).toMatchObject({ target: "uncommitted", split: [changed.file] })
    expect(split).not.toHaveProperty("patches")
  })

  test("without a split check, the net patch is not claimed complete", () => {
    expect(resolveScope(dirty)).not.toHaveProperty("patches")
  })
})

describe("resolveScope from a subdirectory", () => {
  const nested = { info: info("feature"), base, visible: "packages/app" }

  test("a clean partial view never reports an empty checkout", () => {
    expect(resolveScope({ ...nested, status: [], branchDiff: [] })).toMatchObject({
      target: "branch",
      files: [],
      visible: "packages/app",
    })
    expect(resolveScope({ ...nested, info: info(undefined), status: [] })).toEqual({
      target: "uncommitted",
      files: [],
      size: { lines: 0, files: 0, tier: "small" },
      visible: "packages/app",
    })
    expect(resolveScope({ ...nested, status: [], target: { kind: "uncommitted" } })).toMatchObject({
      target: "uncommitted",
      visible: "packages/app",
    })
  })

  test("a partial view carries no patches, so the prompt does not claim a complete diff", () => {
    const working: FileDiff.Info = { ...changed, patch: "@@" }
    expect(resolveScope({ ...nested, status: [changed], working: [working] })).not.toHaveProperty("patches")
    expect(resolveScope({ ...nested, status: [], branchDiff: [commit] })).not.toHaveProperty("patches")
  })
})

describe("resolveScope with an explicit target", () => {
  const clean = { info: info("feature"), status: [], base, branchDiff: [commit] }
  const dirty = { ...clean, status: [changed] }

  test("an explicit branch review includes work in progress, from the branch diff", () => {
    const withWork: FileDiff.Info = { ...changed, patch: "" }
    expect(resolveScope({ ...dirty, branchDiff: [commit, withWork], target: { kind: "branch" } })).toEqual(
      diverged("branch", [commit, withWork]),
    )
  })

  test("a branch review against a named base reports where the base came from", () => {
    const named: Base = { ref: "release/x", source: "argument" }
    expect(resolveScope({ ...clean, base: named, target: { kind: "branch", base: "release/x" } })).toEqual(
      diverged("branch", [commit], named),
    )
  })

  test("a base that does not resolve or shares no history is unavailable, never replaced", () => {
    expect(resolveScope({ ...clean, branchDiff: undefined, target: { kind: "branch" } })).toMatchObject({
      target: "unavailable",
      reason: expect.stringContaining("no common history"),
    })
  })

  test("a worktree review compares against its recorded parent", () => {
    const parent: Base = { ref: "origin/main", source: "worktree" }
    expect(resolveScope({ ...dirty, base: parent, target: { kind: "worktree" } })).toEqual(
      diverged("worktree", [commit], parent),
    )
  })

  test("an explicit uncommitted target on a clean tree is empty", () => {
    expect(resolveScope({ ...clean, target: { kind: "uncommitted" } })).toEqual({ target: "empty" })
  })

  test("a commit ref reviews that commit over uncommitted work", () => {
    expect(resolveScope({ ...dirty, target: { kind: "commit", ref: "abc1234" } })).toEqual({
      target: "commit",
      ref: "abc1234",
    })
  })

  test("an explicit branch target without a base is unavailable", () => {
    const result = resolveScope({ ...clean, base: null, target: { kind: "branch" } })
    expect(result).toMatchObject({ target: "unavailable" })
    expect(result).toHaveProperty("reason", expect.stringContaining("feature"))
  })

  test("an explicit branch or worktree target on a detached HEAD is unavailable", () => {
    for (const kind of ["branch", "worktree"] as const)
      expect(resolveScope({ ...dirty, info: info(undefined), target: { kind } })).toMatchObject({
        target: "unavailable",
        reason: expect.stringContaining("detached"),
      })
  })

  test("targets the harness cannot resolve still run, for the model to gather", () => {
    const bare = { info: info("feature"), status: [], base: null }
    expect(resolveScope({ ...bare, target: { kind: "staged" } })).toEqual({ target: "staged" })
    expect(resolveScope({ ...bare, target: { kind: "unpushed" } })).toEqual({ target: "unpushed" })
    expect(resolveScope({ ...bare, target: { kind: "pull-request", ref: "123" } })).toEqual({
      target: "pull-request",
      ref: "123",
    })
  })

  test("no repository wins over any explicit target", () => {
    expect(
      resolveScope({ info: { branch: {} }, status: [], base: null, target: { kind: "commit", ref: "abc1234" } }),
    ).toEqual({ target: "no-repository" })
  })
})

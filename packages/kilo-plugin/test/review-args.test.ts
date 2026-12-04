import { describe, expect, test } from "bun:test"
import { isCancelArgs, parseArgs } from "../src/review/args"

const refs = new Set(["main", "origin/dev", "release/next", "develop"])

describe("parseArgs", () => {
  test("empty and guidance-only input infer the target", () => {
    expect(parseArgs("")).toEqual({ target: undefined, effort: "normal", guidance: "" })
    expect(parseArgs("focus on tests")).toEqual({ target: undefined, effort: "normal", guidance: "focus on tests" })
  })

  test("explicit local scopes", () => {
    expect(parseArgs("Uncommitted focus on tests")).toEqual({
      target: { kind: "uncommitted" },
      effort: "normal",
      guidance: "focus on tests",
    })
    expect(parseArgs("staged focus on auth")).toEqual({
      target: { kind: "staged" },
      effort: "normal",
      guidance: "focus on auth",
    })
    expect(parseArgs("unpushed")).toMatchObject({ target: { kind: "unpushed" } })
    expect(parseArgs("commits")).toMatchObject({ target: { kind: "unpushed" } })
    expect(parseArgs("worktree check auth")).toEqual({
      target: { kind: "worktree" },
      effort: "normal",
      guidance: "check auth",
    })
  })

  test("several scope words choose the first in the fixed order; the others stay guidance", () => {
    expect(parseArgs("staged worktree")).toEqual({ target: { kind: "worktree" }, effort: "normal", guidance: "staged" })
    expect(parseArgs("uncommitted staged")).toMatchObject({ target: { kind: "staged" }, guidance: "uncommitted" })
    expect(parseArgs("branch unpushed")).toMatchObject({ target: { kind: "unpushed" }, guidance: "branch" })
    expect(parseArgs("abc1234 uncommitted")).toMatchObject({ target: { kind: "uncommitted" }, guidance: "abc1234" })
    expect(parseArgs("branch abc1234")).toMatchObject({ target: { kind: "branch", base: "abc1234" } })
  })

  test("branch takes a base when it resolves or is named, and otherwise reads it as guidance", () => {
    expect(parseArgs("branch", refs)).toEqual({ target: { kind: "branch" }, effort: "normal", guidance: "" })
    expect(parseArgs("branch origin/dev focus on api", refs)).toEqual({
      target: { kind: "branch", base: "origin/dev" },
      effort: "normal",
      guidance: "focus on api",
    })
    expect(parseArgs("branch tests", refs)).toEqual({ target: { kind: "branch" }, effort: "normal", guidance: "tests" })
    expect(parseArgs("branch base=release/x", refs)).toMatchObject({ target: { kind: "branch", base: "release/x" } })
    expect(parseArgs("branch against develop", refs)).toMatchObject({ target: { kind: "branch", base: "develop" } })
    expect(parseArgs("branch vs main", refs)).toMatchObject({ target: { kind: "branch", base: "main" } })
    expect(parseArgs("branch compare to release/next", refs)).toMatchObject({
      target: { kind: "branch", base: "release/next" },
      guidance: "",
    })
  })

  test("a named base ref alone selects branch review", () => {
    expect(parseArgs("origin/dev", refs)).toEqual({ target: { kind: "branch", base: "origin/dev" }, effort: "normal", guidance: "" })
    expect(parseArgs("base main", refs)).toMatchObject({ target: { kind: "branch", base: "main" } })
    expect(parseArgs("against origin/dev check perf", refs)).toEqual({
      target: { kind: "branch", base: "origin/dev" },
      effort: "normal",
      guidance: "check perf",
    })
    expect(parseArgs("vs release/next", refs)).toMatchObject({ target: { kind: "branch", base: "release/next" } })
    expect(parseArgs("compare to develop", refs)).toMatchObject({ target: { kind: "branch", base: "develop" } })
  })

  test("explicitly named bases are preserved even if they are not in the branch list", () => {
    for (const form of ["base=nowhere", "base nowhere", "against nowhere", "vs nowhere", "compare to nowhere"]) {
      expect(parseArgs(`branch ${form} focus on auth`, refs)).toEqual({
        target: { kind: "branch", base: "nowhere" },
        effort: "normal",
        guidance: "focus on auth",
      })
    }
    expect(parseArgs("base=nowhere", refs)).toMatchObject({ target: { kind: "branch", base: "nowhere" } })
    expect(parseArgs("branch against HEAD~2", refs)).toMatchObject({ target: { kind: "branch", base: "HEAD~2" } })
  })

  test("an explicit base assignment later in a branch request is not lost", () => {
    expect(parseArgs("branch focus on auth base=missing", refs)).toEqual({
      target: { kind: "branch", base: "missing" },
      effort: "normal",
      guidance: "focus on auth",
    })
    expect(parseArgs("branch quick base=missing focus on auth", refs)).toEqual({
      target: { kind: "branch", base: "missing" },
      effort: "quick",
      guidance: "focus on auth",
    })
    expect(parseArgs("branch focus BASE=main on auth", refs)).toEqual({
      target: { kind: "branch", base: "main" },
      effort: "normal",
      guidance: "focus on auth",
    })
  })

  test("a later base assignment does not change scope precedence or other guidance", () => {
    for (const kind of ["worktree", "staged", "unpushed", "uncommitted"] as const) {
      expect(parseArgs(`branch focus base=missing ${kind}`, refs)).toEqual({
        target: { kind },
        effort: "normal",
        guidance: "branch focus base=missing",
      })
    }
    expect(parseArgs("branch main focus base=missing", refs)).toEqual({
      target: { kind: "branch", base: "main" },
      effort: "normal",
      guidance: "focus base=missing",
    })
    expect(parseArgs("branch focus base=missing base=main", refs)).toEqual({
      target: { kind: "branch", base: "missing" },
      effort: "normal",
      guidance: "focus base=main",
    })
    expect(parseArgs("base=missing branch focus", refs)).toEqual({
      target: { kind: "branch" },
      effort: "normal",
      guidance: "base=missing focus",
    })
    expect(parseArgs("branch focus against main", refs)).toEqual({
      target: { kind: "branch" },
      effort: "normal",
      guidance: "focus against main",
    })
    expect(parseArgs("branch 'focus on base=missing'", refs)).toEqual({
      target: { kind: "branch" },
      effort: "normal",
      guidance: "focus on base=missing",
    })
  })

  test("unresolved references without an explicit branch or base assignment remain guidance", () => {
    for (const text of ["security", "against nowhere", "focus on base cases", "protect against injection"]) {
      expect(parseArgs(text, refs)).toEqual({ target: undefined, effort: "normal", guidance: text })
    }
    expect(parseArgs("branch nowhere", refs)).toEqual({ target: { kind: "branch" }, effort: "normal", guidance: "nowhere" })
  })

  test("explicit option-like bases fail instead of reaching Git or falling back", () => {
    for (const text of [
      "base=--output=x",
      "branch base=--output=x",
      "branch base --output=x",
      "branch against --output=x",
      "branch vs --output=x",
      "branch compare to --output=x",
    ]) {
      expect(parseArgs(text, refs)).toEqual({ reason: "A base ref cannot start with `-`." })
    }
    // Not after `branch`, an option-like word is never a base: it stays guidance and never reaches Git.
    expect(parseArgs("against --upload-pack", new Set(["--upload-pack"]))).toEqual({
      target: undefined,
      effort: "normal",
      guidance: "against --upload-pack",
    })
  })

  test("a commit hash is a commit target and the rest is guidance", () => {
    expect(parseArgs("abc1234 check the migration")).toEqual({
      target: { kind: "commit", ref: "abc1234" },
      effort: "normal",
      guidance: "check the migration",
    })
    expect(parseArgs("1234567")).toMatchObject({ target: { kind: "commit", ref: "1234567" } })
  })

  test("a pull request leads the input as a number or GitHub URL", () => {
    expect(parseArgs("123")).toMatchObject({ target: { kind: "pull-request", ref: "123" } })
    expect(parseArgs("#123 check tests")).toEqual({
      target: { kind: "pull-request", ref: "123" },
      effort: "normal",
      guidance: "check tests",
    })
    expect(parseArgs("https://github.com/Kilo-Org/kilocode/pull/1")).toMatchObject({
      target: { kind: "pull-request", ref: "https://github.com/Kilo-Org/kilocode/pull/1" },
    })
    expect(parseArgs("focus on 123")).toMatchObject({ target: undefined, guidance: "focus on 123" })
  })

  test("`pull-request <ref>` and `pr <ref>` select a pull request anywhere in the input", () => {
    expect(parseArgs("pull-request 42")).toEqual({ target: { kind: "pull-request", ref: "42" }, effort: "normal", guidance: "" })
    expect(parseArgs("quick pr #7 check auth")).toEqual({
      target: { kind: "pull-request", ref: "7" },
      effort: "quick",
      guidance: "check auth",
    })
    expect(parseArgs("check the pr flow")).toEqual({ target: undefined, effort: "normal", guidance: "check the pr flow" })
    // Only a leading `pull-request` is read as a missing target; in prose it stays guidance, like `pr`.
    expect(parseArgs("staged pull-request flow")).toEqual({
      target: { kind: "staged" },
      effort: "normal",
      guidance: "pull-request flow",
    })
    for (const text of ["pull-request", "pull-request abc"])
      expect(parseArgs(text)).toEqual({ reason: "`pull-request` takes a pull request number or GitHub URL." })
  })

  test("a pull request URL on another host is rejected, not reviewed as guidance", () => {
    for (const url of [
      "https://github.example.com/o/r/pull/3",
      "https://gitlab.com/o/r/merge_requests/3",
      "https://gitlab.com/group/project/-/merge_requests/3",
      "https://bitbucket.org/ws/repo/pull-requests/3",
    ])
      expect(parseArgs(`${url} focus`)).toEqual({ reason: "Only github.com pull request URLs are supported." })
  })

  test("a github.com pull request URL anywhere else is guidance, not another host", () => {
    expect(parseArgs("focus on https://github.com/o/r/pull/12")).toEqual({
      target: undefined,
      effort: "normal",
      guidance: "focus on https://github.com/o/r/pull/12",
    })
    expect(parseArgs("staged https://github.com/o/r/pull/12")).toEqual({
      target: { kind: "staged" },
      effort: "normal",
      guidance: "https://github.com/o/r/pull/12",
    })
  })

  test("guidance naming an Object.prototype member is not a target", () => {
    for (const text of ["focus on constructor usage", "toString", "check __proto__ and hasOwnProperty"])
      expect(parseArgs(text)).toEqual({ target: undefined, effort: "normal", guidance: text })
  })

  test("the effort flags", () => {
    for (const word of ["-q", "--quick", "quick"]) expect(parseArgs(word)).toMatchObject({ effort: "quick" })
    for (const word of ["-d", "--deep", "deep"]) expect(parseArgs(word)).toMatchObject({ effort: "deep" })
    expect(parseArgs("-q focus on auth")).toEqual({ target: undefined, effort: "quick", guidance: "focus on auth" })
    expect(parseArgs("--effort 2")).toMatchObject({ effort: "quick", guidance: "" })
    expect(parseArgs("--effort 3")).toMatchObject({ effort: "quick" })
    expect(parseArgs("--effort 5")).toMatchObject({ effort: "normal", guidance: "" })
    expect(parseArgs("--effort 8")).toMatchObject({ effort: "deep" })
    expect(parseArgs("--effort 9 staged")).toMatchObject({ effort: "deep", target: { kind: "staged" }, guidance: "" })
  })

  test("quoted guidance stays one token without its quotes", () => {
    expect(parseArgs(`deep "the auth path"`)).toEqual({ target: undefined, effort: "deep", guidance: "the auth path" })
  })

  test("text it cannot read becomes guidance", () => {
    expect(parseArgs("quick deep")).toEqual({ target: undefined, effort: "quick", guidance: "deep" })
    expect(parseArgs("--frobnicate staged")).toEqual({ target: { kind: "staged" }, effort: "normal", guidance: "--frobnicate" })
  })

  test("invalid effort values fail instead of becoming targets or using the default effort", () => {
    for (const text of [
      "--effort",
      "--effort 0",
      "--effort 11",
      "--effort 1.5",
      "--effort 1234567",
      "--effort abc1234",
      "--effort main",
      "--effort staged",
      "--effort base=main",
      "--effort deep",
      "staged --effort 11",
      "--effort 1234567 staged",
    ]) {
      expect(parseArgs(text, refs)).toEqual({ reason: "`--effort` takes a number from 1 to 10." })
    }
  })

  test("parallelism flags and cancel detection", () => {
    expect(parseArgs("--parallelism 4")).toEqual({
      target: undefined,
      effort: "normal",
      parallelism: 4,
      guidance: "",
    })
    expect(parseArgs("staged --parallelism=8 check concurrency")).toEqual({
      target: { kind: "staged" },
      effort: "normal",
      parallelism: 8,
      guidance: "check concurrency",
    })
    for (const text of ["--parallelism", "--parallelism 0", "--parallelism 65", "--parallelism 1.5", "--parallelism=abc"]) {
      expect(parseArgs(text, refs)).toEqual({
        reason: "`--parallelism` takes a whole number from 1 to 64.",
      })
    }
    expect(isCancelArgs("cancel")).toBe(true)
    expect(isCancelArgs("  --cancel  ")).toBe(true)
    expect(isCancelArgs("CANCEL")).toBe(true)
    expect(isCancelArgs("focus on cancel handling")).toBe(false)
    expect(isCancelArgs("")).toBe(false)
  })
})

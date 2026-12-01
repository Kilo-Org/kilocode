import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { parseArgs, resolveArgs } from "../src/review/args"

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
      expect(parseArgs(text, refs)).toEqual({ reason: "A base ref cannot start with `-`.", repair: false })
    }
    expect(parseArgs("against --upload-pack", new Set(["--upload-pack"]))).toHaveProperty("reason")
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

  test("rejects text it cannot read", () => {
    for (const text of ["quick deep", "--effort", "--effort 0", "--effort 11", "--frobnicate"])
      expect(parseArgs(text)).toHaveProperty("reason", expect.any(String))
  })
})

const runtime = (reply: Effect.Effect<string, unknown>) => {
  const prompts: string[] = []
  const generate = (prompt: string) => Effect.suspend(() => (prompts.push(prompt), reply))
  return { generate, prompts }
}
const reason = (text: string) => (parseArgs(text) as { reason: string }).reason

describe("resolveArgs", () => {
  test("parsable text never calls the model", async () => {
    const fake = runtime(Effect.die("unused"))
    expect(await Effect.runPromise(resolveArgs(fake.generate, "deep branch origin/dev", refs))).toEqual({
      target: { kind: "branch", base: "origin/dev" },
      effort: "deep",
      guidance: "",
    })
    expect(fake.prompts).toHaveLength(0)
  })

  test("a missing explicitly named base is retained without model repair", async () => {
    const fake = runtime(Effect.die("unused"))
    for (const text of ["branch against nonexistent focus on tests", "branch focus on tests base=nonexistent"]) {
      expect(await Effect.runPromise(resolveArgs(fake.generate, text, refs))).toEqual({
        target: { kind: "branch", base: "nonexistent" },
        effort: "normal",
        guidance: "focus on tests",
      })
    }
    expect(fake.prompts).toHaveLength(0)
  })

  test("option-like explicit bases fail without model repair", async () => {
    const fake = runtime(Effect.succeed(`{"target":{"kind":"branch"},"effort":"normal","guidance":""}`))
    for (const text of ["base=--output=x", "branch against --output=x"]) {
      const error = await Effect.runPromise(Effect.flip(resolveArgs(fake.generate, text, refs)))
      expect(error.message).toBe("A base ref cannot start with `-`.")
    }
    expect(fake.prompts).toHaveLength(0)
  })

  test("invalid text is repaired from a JSON reply", async () => {
    const fake = runtime(Effect.succeed(`{"target":{"kind":"branch"},"effort":"quick","guidance":"auth"}`))
    expect(await Effect.runPromise(resolveArgs(fake.generate, "quick deep branch auth"))).toEqual({
      target: { kind: "branch" },
      effort: "quick",
      guidance: "auth",
    })
    expect(fake.prompts).toHaveLength(1)
    expect(fake.prompts[0]).toContain("quick deep branch auth")
  })

  test("the repair prompt shows the schema with its field descriptions", async () => {
    const fake = runtime(Effect.succeed(`{"effort":"normal","guidance":""}`))
    await Effect.runPromise(resolveArgs(fake.generate, "--frobnicate"))
    expect(fake.prompts[0]).toContain('"worktree"')
    expect(fake.prompts[0]).toContain("recorded parent branch")
  })

  test("a fenced JSON reply is decoded", async () => {
    const fake = runtime(Effect.succeed('```json\n{"effort":"normal","guidance":"staged changes"}\n```'))
    expect(await Effect.runPromise(resolveArgs(fake.generate, "--frobnicate"))).toEqual({
      effort: "normal",
      guidance: "staged changes",
    })
  })

  test("a reply that fails the schema fails with the parser's reason", async () => {
    for (const reply of [
      `{"effort":"max","guidance":""}`,
      `{"target":{"kind":"commit","ref":"zz"},"effort":"normal","guidance":""}`,
      "not json",
    ]) {
      const error = await Effect.runPromise(Effect.flip(resolveArgs(runtime(Effect.succeed(reply)).generate, "--frobnicate")))
      expect(error).toBeInstanceOf(Error)
      expect(error.message).toBe(reason("--frobnicate"))
    }
  })

  test("a model failure fails with the parser's reason", async () => {
    const error = await Effect.runPromise(Effect.flip(resolveArgs(runtime(Effect.fail("offline")).generate, "quick deep")))
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe(reason("quick deep"))
  })
})

import { describe, expect, test } from "bun:test"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { help, parseCommand, tokenizeArgs } from "../src/review/args"

describe("tokenizeArgs", () => {
  test("splits unquoted, double-quoted, single-quoted, and escaped arguments", () => {
    expect(tokenizeArgs("")).toEqual([])
    expect(tokenizeArgs("   \t\n  ")).toEqual([])
    expect(tokenizeArgs(`--staged --attn "focus on error handling"`)).toEqual([
      "--staged",
      "--attn",
      "focus on error handling",
    ])
    expect(tokenizeArgs(`--attn 'check "auth" & tokens'`)).toEqual(["--attn", 'check "auth" & tokens'])
    expect(tokenizeArgs(`--attn "escaped \\"quote\\" and \\\\ slash"`)).toEqual([
      "--attn",
      'escaped "quote" and \\ slash',
    ])
    expect(tokenizeArgs(`--attn="inline quoted value"`)).toEqual(["--attn=inline quoted value"])
    expect(tokenizeArgs(`--attn ""`)).toEqual(["--attn", ""])
  })

  test("rejects unclosed quotes and trailing escapes", () => {
    expect(tokenizeArgs(`--attn "unclosed`)).toEqual({ reason: "Unclosed quote in `/review` arguments." })
    expect(tokenizeArgs(`--attn 'unclosed`)).toEqual({ reason: "Unclosed quote in `/review` arguments." })
    expect(tokenizeArgs(`--base main\\`)).toEqual({
      reason: "Incomplete escape sequence at end of `/review` arguments.",
    })
  })
})

describe("parseCommand", () => {
  test("empty input infers the target with no guidance", () => {
    expect(parseCommand("")).toEqual({ kind: "run", args: { guidance: "" } })
    expect(parseCommand("   ")).toEqual({ kind: "run", args: { guidance: "" } })
  })

  test("parses explicit double-dash target flags", () => {
    expect(parseCommand("--uncommitted")).toEqual({
      kind: "run",
      args: { target: { kind: "uncommitted" }, guidance: "" },
    })
    expect(parseCommand("--staged")).toEqual({
      kind: "run",
      args: { target: { kind: "staged" }, guidance: "" },
    })
    expect(parseCommand("--unpushed")).toEqual({
      kind: "run",
      args: { target: { kind: "unpushed" }, guidance: "" },
    })
    expect(parseCommand("--worktree")).toEqual({
      kind: "run",
      args: { target: { kind: "worktree" }, guidance: "" },
    })
    expect(parseCommand("--branch")).toEqual({
      kind: "run",
      args: { target: { kind: "branch" }, guidance: "" },
    })
    expect(parseCommand("--base origin/dev")).toEqual({
      kind: "run",
      args: { target: { kind: "branch", base: "origin/dev" }, guidance: "" },
    })
    expect(parseCommand("--branch --base=release/next")).toEqual({
      kind: "run",
      args: { target: { kind: "branch", base: "release/next" }, guidance: "" },
    })
    expect(parseCommand("--base HEAD~2")).toEqual({
      kind: "run",
      args: { target: { kind: "branch", base: "HEAD~2" }, guidance: "" },
    })
    expect(parseCommand("--commit abc1234")).toEqual({
      kind: "run",
      args: { target: { kind: "commit", ref: "abc1234" }, guidance: "" },
    })
    expect(parseCommand("--pr 123")).toEqual({
      kind: "run",
      args: { target: { kind: "pull-request", ref: "123" }, guidance: "" },
    })
    expect(parseCommand("--pr #456")).toEqual({
      kind: "run",
      args: { target: { kind: "pull-request", ref: "456" }, guidance: "" },
    })
    expect(parseCommand("--pr https://github.com/Kilo-Org/kilocode/pull/42")).toEqual({
      kind: "run",
      args: {
        target: { kind: "pull-request", ref: "https://github.com/Kilo-Org/kilocode/pull/42" },
        guidance: "",
      },
    })
  })

  test("parses guidance via --attn and supports multiple --attn flags", () => {
    expect(parseCommand(`--staged --attn "focus on auth $& $$"`)).toEqual({
      kind: "run",
      args: { target: { kind: "staged" }, guidance: "focus on auth $& $$" },
    })
    expect(parseCommand(`--attn="check migrations" --attn 'watch for lock contention'`)).toEqual({
      kind: "run",
      args: { guidance: "check migrations\nwatch for lock contention" },
    })
    expect(parseCommand(`--attn ""`)).toEqual({ reason: "`--attn` requires a non-empty prompt." })
    expect(parseCommand(`--attn "   "`)).toEqual({ reason: "`--attn` requires a non-empty prompt." })
  })

  test("rejects free text, bare keywords, single-dash flags, unknown flags, and -- terminator", () => {
    for (const text of [
      "focus on tests",
      "staged",
      "uncommitted",
      "branch main",
      "base main",
      "base=main",
      "against main",
      "vs main",
      "quick",
      "deep",
      "cancel",
      "abc1234",
      "123",
      "#123",
      "pr 123",
      "pull-request 123",
      "--staged focus on auth",
      "--branch main",
    ]) {
      const result = parseCommand(text)
      expect("reason" in result).toBe(true)
    }

    for (const shortFlag of ["-q", "-d", "-b main", "-h", "-p 4"]) {
      const result = parseCommand(shortFlag)
      expect("reason" in result).toBe(true)
      expect((result as { reason: string }).reason).toContain("Unknown option")
    }

    const unknown = parseCommand("--frobnicate --staged")
    expect("reason" in unknown).toBe(true)
    expect((unknown as { reason: string }).reason).toContain("--frobnicate")

    const terminator = parseCommand("--staged --")
    expect("reason" in terminator).toBe(true)
    expect((terminator as { reason: string }).reason).toContain("`--`")
  })

  test("rejects conflicting targets and duplicate non-repeatable flags", () => {
    expect("reason" in parseCommand("--staged --uncommitted")).toBe(true)
    expect("reason" in parseCommand("--staged --base main")).toBe(true)
    expect("reason" in parseCommand("--worktree --branch")).toBe(true)
    expect("reason" in parseCommand("--commit abc1234 --pr 42")).toBe(true)
    expect(parseCommand("--base main --base dev")).toEqual({ reason: "Option `--base` may only be specified once." })
    expect(parseCommand("--parallelism 2 --parallelism 4")).toEqual({
      reason: "Option `--parallelism` may only be specified once.",
    })
    expect(parseCommand("--staged --staged")).toEqual({ reason: "Option `--staged` may only be specified once." })
  })

  test("validates base, commit, and pull request values", () => {
    expect(parseCommand("--base=--output=x")).toEqual({ reason: "A base ref cannot start with `-`." })
    expect(parseCommand(`--base "  "`)).toEqual({ reason: "`--base` requires a non-empty ref." })
    expect(parseCommand("--commit not-a-hash")).toEqual({
      reason: "`--commit` takes a 7-40 character hexadecimal commit hash.",
    })
    expect(parseCommand("--commit 123456")).toEqual({
      reason: "`--commit` takes a 7-40 character hexadecimal commit hash.",
    })
    expect(parseCommand("--pr 0")).toEqual({
      reason: "`--pr` takes a pull request number or github.com pull request URL.",
    })
    expect(parseCommand("--pr abc")).toEqual({
      reason: "`--pr` takes a pull request number or github.com pull request URL.",
    })
    for (const url of [
      "https://github.example.com/o/r/pull/3",
      "https://gitlab.com/o/r/merge_requests/3",
      "https://gitlab.com/group/project/-/merge_requests/3",
      "https://bitbucket.org/ws/repo/pull-requests/3",
    ]) {
      expect(parseCommand(`--pr ${url}`)).toEqual({ reason: "Only github.com pull request URLs are supported." })
    }
  })

  test("rejects the removed effort flags: review depth follows input size and model context", () => {
    for (const text of ["--quick", "--deep", "--effort 5", "--effort=10 --staged"]) {
      expect("reason" in parseCommand(text)).toBe(true)
    }
  })

  test("parses execution overrides: --parallelism, --model, --variant, and --inherit-model", () => {
    expect(parseCommand("--parallelism 4")).toEqual({
      kind: "run",
      args: { parallelism: 4, guidance: "" },
    })
    expect(parseCommand("--staged --parallelism=8")).toEqual({
      kind: "run",
      args: { target: { kind: "staged" }, parallelism: 8, guidance: "" },
    })
    for (const text of ["--parallelism 0", "--parallelism 65", "--parallelism 1.5", "--parallelism=abc"]) {
      expect(parseCommand(text)).toEqual({ reason: "`--parallelism` takes a whole number from 1 to 64." })
    }

    expect(parseCommand("--model anthropic/claude-sonnet-4")).toEqual({
      kind: "run",
      args: {
        model: Model.Ref.make({
          providerID: Provider.ID.make("anthropic"),
          id: Model.ID.make("claude-sonnet-4"),
        }),
        guidance: "",
      },
    })
    expect(parseCommand("--model anthropic/claude-sonnet-4#high")).toEqual({
      kind: "run",
      args: {
        model: Model.Ref.make({
          providerID: Provider.ID.make("anthropic"),
          id: Model.ID.make("claude-sonnet-4"),
          variant: Model.VariantID.make("high"),
        }),
        guidance: "",
      },
    })
    expect(parseCommand("--model anthropic/claude-sonnet-4 --variant high")).toEqual({
      kind: "run",
      args: {
        model: Model.Ref.make({
          providerID: Provider.ID.make("anthropic"),
          id: Model.ID.make("claude-sonnet-4"),
          variant: Model.VariantID.make("high"),
        }),
        guidance: "",
      },
    })
    expect(parseCommand("--variant medium")).toEqual({
      kind: "run",
      args: {
        variant: Model.VariantID.make("medium"),
        guidance: "",
      },
    })
    expect(parseCommand("--inherit-model")).toEqual({
      kind: "run",
      args: { inheritModel: true, guidance: "" },
    })
    expect(parseCommand("--inherit-model --variant high")).toEqual({
      kind: "run",
      args: {
        inheritModel: true,
        variant: Model.VariantID.make("high"),
        guidance: "",
      },
    })

    expect(parseCommand("--model not-a-model")).toEqual({
      reason: "`--model` takes `<provider>/<model>` or `<provider>/<model>#<variant>`.",
    })
    expect(parseCommand("--model anthropic/claude#low --variant high")).toEqual({
      reason: "Specify a variant with either `--model <provider>/<model>#<variant>` or `--variant <variant>`, not both.",
    })
    expect(parseCommand("--model anthropic/claude --inherit-model")).toEqual({
      reason: "`--model` and `--inherit-model` cannot be used together.",
    })
    expect(parseCommand(`--variant "bad variant"`)).toEqual({
      reason: "`--variant` requires a non-empty variant name without whitespace.",
    })
  })

  test("parses --help and --cancel actions", () => {
    expect(parseCommand("--help")).toEqual({ kind: "help" })
    expect(parseCommand("  --help  ")).toEqual({ kind: "help" })
    expect(parseCommand("--staged --help")).toEqual({ kind: "help" })
    expect(parseCommand("--cancel")).toEqual({ kind: "cancel" })
    expect(parseCommand("--cancel --staged")).toEqual({
      reason: "`--cancel` cannot be combined with other options.",
    })
    expect(help()).toContain("--attn")
    expect(help()).toContain("--inherit-model")
    expect(help()).toContain("--model")
    expect(help()).toContain("--variant")
    expect(help()).toContain("--parallelism")
    expect(help()).toContain("--base")
    expect(help()).toContain("--cancel")
    expect(help()).toContain("--help")
  })
})

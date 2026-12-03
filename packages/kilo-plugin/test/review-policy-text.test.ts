import { describe, expect } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { FSUtil } from "@opencode/util/fs-util"
import { testEffect } from "../../core/test/lib/effect"
import { githubPullRequestRepo, githubRepo } from "../src/review/github"
import { hasPolicyFile } from "../src/review/policyText"
import type { Scope } from "../src/review/scope"

const it = testEffect(AppNodeBuilder.build(FSUtil.node))
// Creating a symlink or FIFO on Windows needs privileges or tools the test runner may not have.
const unixOnly = process.platform === "win32" ? it.live.skip : it.live

const tmp = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-policy-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
)

describe("githubRepo and githubPullRequestRepo", () => {
  it.live("extracts normalized owner/repo from github.com remotes and PR URLs", () =>
    Effect.sync(() => {
      expect(githubRepo("https://github.com/Kilo-Org/kilocode.git")).toBe("kilo-org/kilocode")
      expect(githubRepo("https://github.com/Kilo-Org/kilocode")).toBe("kilo-org/kilocode")
      expect(githubRepo("git@github.com:Kilo-Org/kilocode.git")).toBe("kilo-org/kilocode")
      expect(githubRepo("ssh://git@github.com/Kilo-Org/kilocode.git")).toBe("kilo-org/kilocode")
      expect(githubRepo("https://gitlab.com/kilo-org/kilocode.git")).toBeUndefined()

      expect(githubPullRequestRepo("https://github.com/Other-Org/Other-Repo/pull/42")).toBe("other-org/other-repo")
      expect(githubPullRequestRepo("https://github.com/Other-Org/Other-Repo/pull/42/files")).toBe("other-org/other-repo")
      expect(githubPullRequestRepo("42")).toBeUndefined()
    }),
  )
})

describe("hasPolicyFile", () => {
  it.live("is true when a non-empty regular REVIEW.md exists at the given directory", () =>
    Effect.gen(function* () {
      const dir = yield* tmp
      writeFileSync(path.join(dir, "REVIEW.md"), "# Review\n\nFlag style.\n")
      expect(yield* hasPolicyFile({ directory: dir })).toBe(true)
    }),
  )

  it.live("is false when REVIEW.md is missing or empty", () =>
    Effect.gen(function* () {
      const dir = yield* tmp
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)
      expect(yield* hasPolicyFile({ directory: path.join(dir, "missing") })).toBe(false)
      writeFileSync(path.join(dir, "REVIEW.md"), "")
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)
    }),
  )

  it.live("checks only the given directory, not a parent or a child", () =>
    Effect.gen(function* () {
      const dir = yield* tmp
      mkdirSync(path.join(dir, "child"))
      writeFileSync(path.join(dir, "REVIEW.md"), "root policy\n")
      expect(yield* hasPolicyFile({ directory: path.join(dir, "child") })).toBe(false)
      rmSync(path.join(dir, "REVIEW.md"))
      writeFileSync(path.join(dir, "child", "REVIEW.md"), "child policy\n")
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)
    }),
  )

  it.live("is false when REVIEW.md is a directory", () =>
    Effect.gen(function* () {
      const dir = yield* tmp
      mkdirSync(path.join(dir, "REVIEW.md"))
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)
    }),
  )

  unixOnly("is false when REVIEW.md is a symlink or named pipe", () =>
    Effect.gen(function* () {
      const root = yield* tmp
      const dir = path.join(root, "checkout")
      mkdirSync(dir)
      writeFileSync(path.join(dir, "notes.md"), "shared policy\n")
      symlinkSync(path.join(dir, "notes.md"), path.join(dir, "REVIEW.md"))
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)

      rmSync(path.join(dir, "REVIEW.md"))
      writeFileSync(path.join(root, "outside.md"), "not the policy\n")
      symlinkSync(path.join(root, "outside.md"), path.join(dir, "REVIEW.md"))
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)

      rmSync(path.join(dir, "REVIEW.md"))
      execFileSync("mkfifo", [path.join(dir, "REVIEW.md")])
      expect(yield* hasPolicyFile({ directory: dir })).toBe(false)
    }),
  )

  it.live("is false for cross-repository GitHub PR URLs", () =>
    Effect.gen(function* () {
      const dir = yield* tmp
      writeFileSync(path.join(dir, "REVIEW.md"), "local repo policy\n")
      const repos = new Set(["kilo-org/kilocode"])

      const crossRepo: Scope = { target: "pull-request", ref: "https://github.com/other-org/other-repo/pull/99" }
      expect(yield* hasPolicyFile({ directory: dir, scope: crossRepo, githubRepos: repos })).toBe(false)

      const sameRepo: Scope = { target: "pull-request", ref: "https://github.com/Kilo-Org/kilocode/pull/99" }
      expect(yield* hasPolicyFile({ directory: dir, scope: sameRepo, githubRepos: repos })).toBe(true)

      const bareNumber: Scope = { target: "pull-request", ref: "99" }
      expect(yield* hasPolicyFile({ directory: dir, scope: bareNumber, githubRepos: repos })).toBe(true)
    }),
  )
})

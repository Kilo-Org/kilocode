import { describe, expect } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { FSUtil } from "@opencode/util/fs-util"
import { testEffect } from "../../core/test/lib/effect"
import { readPolicyText } from "../src/review/policyText"

const it = testEffect(AppNodeBuilder.build(FSUtil.node))
// Windows has no POSIX file modes, and root reads a mode-000 file.
const unreadable = process.platform === "win32" || process.getuid?.() === 0 ? it.live.skip : it.live
// Creating a symlink on Windows needs a privilege the test runner may not have.
const symlinks = process.platform === "win32" ? it.live.skip : it.live

const tmp = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(os.tmpdir(), "review-policy-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
)

describe("readPolicyText", () => {
  it.live("returns the text of REVIEW.md at the given directory", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      writeFileSync(path.join(dir, "REVIEW.md"), "# Review\n\nFlag style.\n")
      expect(yield* readPolicyText(fs, dir)).toBe("# Review\n\nFlag style.\n")
    }),
  )

  it.live("is undefined when there is no REVIEW.md", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
      expect(yield* readPolicyText(fs, path.join(dir, "missing"))).toBeUndefined()
    }),
  )

  it.live("is undefined for an empty or whitespace-only REVIEW.md", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      for (const text of ["", " \n\t\n"]) {
        writeFileSync(path.join(dir, "REVIEW.md"), text)
        expect(yield* readPolicyText(fs, dir)).toBeUndefined()
      }
    }),
  )

  it.live("reads only the given directory, not a parent or a child", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      mkdirSync(path.join(dir, "child"))
      writeFileSync(path.join(dir, "REVIEW.md"), "root policy\n")
      expect(yield* readPolicyText(fs, path.join(dir, "child"))).toBeUndefined()
      rmSync(path.join(dir, "REVIEW.md"))
      writeFileSync(path.join(dir, "child", "REVIEW.md"), "child policy\n")
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
    }),
  )

  it.live("is undefined when REVIEW.md is a directory", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      mkdirSync(path.join(dir, "REVIEW.md"))
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
    }),
  )

  symlinks("follows a symlink that resolves inside the checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      writeFileSync(path.join(dir, "notes.md"), "shared policy\n")
      symlinkSync(path.join(dir, "notes.md"), path.join(dir, "REVIEW.md"))
      expect(yield* readPolicyText(fs, dir)).toBe("shared policy\n")
    }),
  )

  symlinks("is undefined when REVIEW.md is a symlink outside the checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const root = yield* tmp
      const dir = path.join(root, "checkout")
      mkdirSync(dir)
      writeFileSync(path.join(root, "outside.md"), "not the policy\n")
      symlinkSync(path.join(root, "outside.md"), path.join(dir, "REVIEW.md"))
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
      rmSync(path.join(dir, "REVIEW.md"))
      symlinkSync(path.join(root, "missing.md"), path.join(dir, "REVIEW.md"))
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
    }),
  )

  unreadable("is undefined when REVIEW.md cannot be read", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = yield* tmp
      writeFileSync(path.join(dir, "REVIEW.md"), "secret policy\n")
      chmodSync(path.join(dir, "REVIEW.md"), 0o000)
      expect(yield* readPolicyText(fs, dir)).toBeUndefined()
    }),
  )
})

import { expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { deniedResource, ignoredPaths } from "../src/project-ignore"

test("project ignore denies and exceptions follow the local filesystem's case rules", () => {
  const rules = "private/\n!private/public.txt"
  const windows = ignoredPaths(rules, "win32")
  expect(windows("PRIVATE\\Secret.txt")).toBe(true)
  expect(windows("private\\PUBLIC.txt")).toBe(false)
  expect(ignoredPaths(rules, "darwin")("PRIVATE/Secret.txt")).toBe(true)
  const linux = ignoredPaths(rules, "linux")
  expect(linux("PRIVATE/Secret.txt")).toBe(false)
  expect(linux("private/PUBLIC.txt")).toBe(true)
})

test("repository file permissions use the worktree root and check every target", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-project-ignore-")))
  const fixtures = path.join(root, "fixtures")
  const check = (...resources: string[]) => Effect.runPromise(deniedResource(root, fixtures, resources))
  try {
    await mkdir(fixtures)
    await writeFile(path.join(root, ".gitignore"), "*.txt\n")
    expect(await check("skip.txt")).toBeUndefined()
    await writeFile(path.join(root, ".kilocodeignore"), "# test\n!fixtures/keep.txt\n/fixtures/*.txt\nextras/\n")
    expect(await check("keep.txt")).toBeUndefined()
    expect(await check("keep.txt", "skip.txt")).toBe("skip.txt")
    expect(await check("nested/deep.txt")).toBe("nested/deep.txt")
    expect(await check("../extras/new")).toBe("../extras/new")
    expect(await check("skill://demo/keep.txt")).toBeUndefined()
    // Machine syntax is opt-in. Otherwise this spells a local directory named "gpu:".
    const machineFile = "gpu:/fixtures/skip.txt"
    expect(await check(machineFile)).toBe(machineFile)
    expect(await Effect.runPromise(deniedResource(root, fixtures, [machineFile], root, true))).toBeUndefined()
    await writeFile(path.join(fixtures, ".kilocodeignore"), "fixtures/keep.txt\n")
    expect(await Effect.runPromise(deniedResource(root, fixtures, ["keep.txt"], fixtures))).toBe("keep.txt")
    await writeFile(path.join(root, ".kilocodeignore"), "*.md")
    expect(await check("skip.txt")).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")("checks symlink targets including prospective creates", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-project-ignore-")))
  try {
    await writeFile(path.join(root, ".kilocodeignore"), "private/\n")
    await mkdir(path.join(root, "private"))
    await symlink("private", path.join(root, "alias"))
    await symlink("private/new.txt", path.join(root, "dangling"))
    for (const resource of ["alias/new.txt", "dangling"]) {
      expect(await Effect.runPromise(deniedResource(root, root, [resource]))).toBe(resource)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

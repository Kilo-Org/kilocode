import { expect, test } from "bun:test"
import { Project } from "ts-morph"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { transformAllImports, transformImports } from "./transform-imports"

test("reports and rewrites mapped imports, exports, dynamic imports, and requires", () => {
  const project = new Project({ useInMemoryFileSystem: true })
  const sourceFile = project.createSourceFile(
    "/a.ts",
    [
      'import { tool } from "@opencode/plugin"',
      'export { x } from "@opencode/sdk/v2"',
      'const a = await import("@opencode/cli")',
      'const b = require("@opencode/sdk")',
      'import { y } from "@opencode/client"',
      "",
    ].join("\n"),
  )

  const changes = transformImports(sourceFile)

  expect(changes.map((change) => `${change.before} -> ${change.after}`)).toEqual([
    "@opencode/plugin -> @kilocode/plugin",
    "@opencode/sdk/v2 -> @kilocode/sdk/v2",
    "@opencode/cli -> @kilocode/cli",
    "@opencode/sdk -> @kilocode/sdk",
  ])
  expect(changes.map((change) => change.line)).toEqual([1, 2, 3, 4])
  expect(changes[0].file).toBe("/a.ts")

  const text = sourceFile.getFullText()
  expect(text).toContain('from "@kilocode/plugin"')
  expect(text).toContain('from "@kilocode/sdk/v2"')
  expect(text).toContain('import("@kilocode/cli")')
  expect(text).toContain('require("@kilocode/sdk")')
  expect(text).toContain('from "@opencode/client"')
})

test("leaves the external @opencode-ai packages that upstream v2 still uses", () => {
  const project = new Project({ useInMemoryFileSystem: true })
  const sourceFile = project.createSourceFile("/b.ts", 'import { x } from "@opencode-ai/pty"\n')

  expect(transformImports(sourceFile)).toEqual([])
  expect(sourceFile.getFullText()).toContain('"@opencode-ai/pty"')
})

test("renames imports in the Kilo packages too, so Kilo code follows a package rename", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kilo-import-rename-"))
  const file = path.join(root, "packages", "kilo-example", "src", "entry.ts")
  const source = 'import { run } from "@opencode/plugin/runtime"\n'
  const cwd = process.cwd()
  try {
    await Bun.write(file, source)
    process.chdir(root)
    const results = await transformAllImports(["packages/kilo-*/src/*.ts"])
    expect(results.flatMap((r) => r.changes.map((c) => [c.before, c.after]))).toEqual([
      ["@opencode/plugin/runtime", "@kilocode/plugin/runtime"],
    ])
    expect(await Bun.file(file).text()).toBe(source)
  } finally {
    process.chdir(cwd)
    await rm(root, { recursive: true, force: true })
  }
})

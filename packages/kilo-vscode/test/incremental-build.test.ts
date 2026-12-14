import { describe, expect, test } from "bun:test"
import type { OutputFile } from "esbuild"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  isTargetFresh,
  pruneRetired,
  snapshotDirectories,
  stampFiles,
  stampOutputs,
  syncOutputFiles,
  type TargetState,
} from "../script/incremental"

function outputFile(filePath: string, text: string): OutputFile {
  const contents = new TextEncoder().encode(text)
  return { path: filePath, contents, hash: "", text }
}

describe("incremental build helpers", () => {
  test("detects unchanged targets and invalidates on input, directory, or output changes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kilo-inc-root-"))
    const dist = path.join(root, "dist")
    const locales = path.join(root, "locales")
    try {
      await mkdir(dist, { recursive: true })
      await mkdir(locales, { recursive: true })
      const input = path.join(root, "input.ts")
      const locale = path.join(locales, "en.ts")
      const out = path.join(dist, "bundle.js")
      await writeFile(input, "export const a = 1\n")
      await writeFile(locale, "export const dict = {}\n")
      await writeFile(out, "console.log(1)\n")

      const state: TargetState = {
        version: 1,
        inputs: stampFiles([input, locale]),
        directories: snapshotDirectories([locales]),
        outputs: stampOutputs(dist, ["bundle.js"]),
      }

      expect(isTargetFresh(state, dist)).toBe(true)

      // Adding a file to a watched macro directory invalidates the target.
      const added = path.join(locales, "de.ts")
      await writeFile(added, "export const dict = {}\n")
      expect(isTargetFresh(state, dist)).toBe(false)
      await rm(added)
      expect(isTargetFresh(state, dist)).toBe(true)

      // Modifying an input file invalidates the target.
      await writeFile(input, "export const a = 22\n")
      expect(isTargetFresh(state, dist)).toBe(false)

      // Restoring inputs and deleting an output invalidates the target.
      const updatedState: TargetState = {
        ...state,
        inputs: stampFiles([input, locale]),
      }
      expect(isTargetFresh(updatedState, dist)).toBe(true)
      await rm(out)
      expect(isTargetFresh(updatedState, dist)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("syncOutputFiles skips unchanged files, updates modified files, and deletes stale outputs", async () => {
    const dist = await mkdtemp(path.join(os.tmpdir(), "kilo-sync-dist-"))
    try {
      const keep = path.join(dist, "chunk-a.js")
      const edit = path.join(dist, "entry.js")
      const stale = path.join(dist, "old-chunk.js")

      const first = await syncOutputFiles(dist, undefined, [
        outputFile(keep, "same-content"),
        outputFile(edit, "version-1"),
        outputFile(stale, "obsolete"),
      ])
      const keepBefore = await stat(keep)

      // Sleep briefly so an accidental rewrite would advance mtimeMs.
      await Bun.sleep(20)

      const second = await syncOutputFiles(dist, first, [
        outputFile(keep, "same-content"),
        outputFile(edit, "version-2"),
      ])
      const keepAfter = await stat(keep)

      expect(keepAfter.mtimeMs).toBe(keepBefore.mtimeMs)
      expect(keepAfter.ino).toBe(keepBefore.ino)
      expect(await readFile(edit, "utf8")).toBe("version-2")
      expect(existsSync(stale)).toBe(false)
      expect(Object.keys(second.outputs).toSorted()).toEqual(["chunk-a.js", "entry.js"])
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })

  test("an open webview can first import its old terminal graph across rebuilds, then expired files are pruned", async () => {
    const dist = await mkdtemp(path.join(os.tmpdir(), "kilo-webview-"))
    try {
      const tab = path.join(dist, "chunks-am/TerminalTab-OLD.js")
      const shared = path.join(dist, "chunks-am/chunk-OLD.js")
      const asset = path.join(dist, "assets/font-OLD.woff")
      const entry = path.join(dist, "agent-manager.js")
      const font = outputFile(asset, "font")
      const first = await syncOutputFiles(dist, undefined, [
        outputFile(entry, 'export const open = () => import("./chunks-am/TerminalTab-OLD.js")'),
        outputFile(tab, 'export { title } from "./chunk-OLD.js"'),
        outputFile(shared, 'export const title = "fish"'),
        outputFile(`${tab}.map`, "map"),
        font,
      ])
      const webview = await import(entry)
      const now = Date.now()
      const day = 24 * 60 * 60 * 1000
      const second = await syncOutputFiles(dist, first, [outputFile(entry, "v2")], now)
      expect(existsSync(`${tab}.map`)).toBe(false)
      const third = await syncOutputFiles(dist, second, [outputFile(entry, "v3")], now + 3 * day)
      expect((await webview.open()).title).toBe("fish")
      expect(await readFile(asset, "utf8")).toBe("font")
      expect(Object.keys(third.outputs)).toEqual(["agent-manager.js"])

      // Reverting a change may bring a retired file back into the current build.
      const fourth = await syncOutputFiles(dist, third, [outputFile(entry, "v4"), font], now + 7 * day)
      expect(existsSync(tab)).toBe(false)
      expect(existsSync(shared)).toBe(false)
      expect(existsSync(asset)).toBe(true)
      expect(fourth.outputs["assets/font-OLD.woff"]).toBeDefined()
      expect(fourth.retired).toEqual({})

      const fifth = await syncOutputFiles(dist, fourth, [outputFile(entry, "v5")], now + 8 * day)
      expect(fifth.retired["assets/font-OLD.woff"]).toBe(now + 15 * day)
      expect(await pruneRetired(dist, fifth.retired, now + 14 * day)).toBe(false)
      expect(existsSync(asset)).toBe(true)
      expect(await pruneRetired(dist, fifth.retired, now + 15 * day)).toBe(true)
      expect(existsSync(asset)).toBe(false)
      expect(fifth.retired).toEqual({})
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })
})

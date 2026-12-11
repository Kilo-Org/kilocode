import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { Effect } from "effect"
import { parse } from "jsonc-parser"
import fs from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Flock } from "@opencode/util/flock"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { settings } from "../../kilo-cli/src/session-sync/settings"
import { writeSessionSyncConfig } from "../src/session-sync-config"

let directory: string
const [json, jsonc] = KiloConfigFiles.names
const disable = { path: ["session_sync"], value: false }
const updateShell = { path: ["shell"], value: "zsh" }

beforeEach(async () => {
  directory = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "kilo-sync-writer-")))
})

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

test("the CLI waits for a settings import and preserves its other edits", async () => {
  const file = path.join(directory, jsonc)
  const original = '// keep\n{"shell":"bash"}\n'
  await fs.writeFile(file, original)
  const replacing = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  const rename = fs.rename
  using _rename = spyOn(fs, "rename").mockImplementation(async (...args) => {
    replacing.resolve()
    await resume.promise
    return rename(...args)
  })
  const acquire = Flock.acquire
  using _lock = spyOn(Flock, "acquire").mockImplementation((key, options) =>
    acquire(key, { ...options, onWait: () => waiting.resolve() }),
  )
  const imported = writeSessionSyncConfig(directory, file, [disable, updateShell])
  const pending: Promise<unknown>[] = [imported]
  try {
    await Promise.race([
      replacing.promise,
      imported.then(() => {
        throw new Error("Import bypassed atomic rename")
      }),
    ])
    const cli = Effect.runPromise(settings(directory).set(true))
    pending.push(cli)
    await Promise.race([
      waiting.promise,
      cli.then(() => {
        throw new Error("CLI bypassed the import lock")
      }),
    ])
    expect(await fs.readFile(file, "utf8")).toBe(original)
    resume.resolve()
    await Promise.all(pending)
    expect(parse((await imported).text)).toEqual({ session_sync: false, shell: "zsh" })
    const final = await fs.readFile(file, "utf8")
    expect(parse(final)).toEqual({ session_sync: true, shell: "zsh" })
    expect(final).toContain("// keep")
    expect((await fs.readdir(directory)).sort()).toEqual([".locks", jsonc])
  } finally {
    resume.resolve()
    await Promise.allSettled(pending)
  }
})

test.each([true, false])(
  "a higher file appearing before replace rebases or rejects the full import (mixed: %s)",
  async (mixed) => {
    const lower = path.join(directory, json)
    const upper = path.join(directory, jsonc)
    const original = '{"shell":"bash"}\n'
    const external = '// external\n{"session_sync":true,"plugins":[]}\n'
    await fs.writeFile(lower, original)
    const open = fs.open
    using _open = spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await open(...args)
      if (args[1] === "wx" && String(args[0]).startsWith(`${lower}.`)) await fs.writeFile(upper, external)
      return handle
    })
    const update = writeSessionSyncConfig(directory, lower, mixed ? [disable, updateShell] : [disable])
    if (mixed) {
      await expect(update).rejects.toThrow("different global configuration files")
      expect(await fs.readFile(upper, "utf8")).toBe(external)
    } else {
      expect((await update).file).toBe(upper)
      expect(await fs.readFile(upper, "utf8")).toBe(external.replace("true", "false"))
    }
    expect(await fs.readFile(lower, "utf8")).toBe(original)
    expect((await fs.readdir(directory)).sort()).toEqual([".locks", json, jsonc])
  },
)

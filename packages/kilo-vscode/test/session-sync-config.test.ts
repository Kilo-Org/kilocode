import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ExtensionContext } from "vscode"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import type { ConfigEntry } from "../src/config-targets"
import type { ConfigEdit, ConfigScope, ToHost, ToWebview } from "../src/protocol"
import { settingsHost } from "../src/settings-host"

const [json, jsonc] = KiloConfigFiles.names as [string, string]
const off = '{"session_sync": false, "shell": "zsh"}\n'
const on = '{"session_sync": true}\n'
const comment = "// global preferences\n"
const originalProfile = process.env.KILO_V2_PROFILE
let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-vscode-sync-")))
  process.env.KILO_V2_PROFILE = root
})

afterEach(async () => {
  if (originalProfile === undefined) delete process.env.KILO_V2_PROFILE
  else process.env.KILO_V2_PROFILE = originalProfile
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

async function fixture(lower?: string, upper?: string) {
  const global = path.join(root, "config", "kilo2")
  const project = path.join(root, "project")
  const entries: ConfigEntry[] = [{ type: "directory", path: global }]
  await mkdir(global, { recursive: true })
  await mkdir(project)
  for (const [file, text] of [
    [json, lower],
    [jsonc, upper],
  ] as const) {
    if (text === undefined) continue
    entries.push({ type: "document", path: path.join(global, file) })
    await writeFile(path.join(global, file), text)
  }
  // A project setting cannot opt the global sync service in or out.
  await writeFile(path.join(project, json), off)
  entries.push({ type: "document", path: path.join(project, json) })
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json(entries) })
  let reply = Promise.withResolvers<ToWebview>()
  const host = settingsHost({
    context: { extensionPath: root, globalStorageUri: { fsPath: root } } as ExtensionContext,
    directory: project,
    server: { get: async () => ({ url: server.url, authorization: "test" }) } as never,
    post: (message) => reply.resolve(message),
  })
  async function send(message: ToHost) {
    reply = Promise.withResolvers<ToWebview>()
    expect(host.handle(message)).toBe(true)
    return reply.promise
  }
  return {
    [Symbol.dispose]() {
      host.dispose()
      server.stop(true)
    },
    global,
    entries,
    async read() {
      const reply = await send({ type: "configRead" })
      if (reply.type !== "configLoaded") throw new Error(reply.type)
      return reply
    },
    async write(
      value: unknown,
      scope: ConfigScope = "global",
      edits: ConfigEdit[] = [{ path: ["session_sync"], value }],
    ) {
      const reply = await send({ type: "configWrite", scope, id: 1, edits })
      if (reply.type !== "configWritten") throw new Error(reply.type)
      return reply
    },
  }
}

test.each([
  [undefined, undefined, true, jsonc],
  ["", undefined, true, json],
  [off, undefined, false, json],
  [undefined, comment, true, jsonc],
  [undefined, off, false, jsonc],
  [on, off, false, jsonc],
  [off, on, true, jsonc],
  [off, "", false, jsonc],
  [off, comment, false, jsonc],
  [off, '{"plugins": [],}', false, jsonc],
] as const)("global documents %j / %j resolve to %s; write %s", async (lower, upper, enabled, filename) => {
  using panel = await fixture(lower, upper)
  const loaded = await panel.read()
  expect(loaded.sessionSync).toBe(enabled)
  expect(loaded.error).toBeUndefined()
  const written = await panel.write(!enabled)
  expect(written.ok).toBe(true)
  expect(written.sessionSync).toBe(!enabled)
  const target = path.join(panel.global, filename)
  const text = await readFile(target, "utf8")
  if (target === loaded.global.path) expect(written.file).toEqual({ scope: "global", path: target, text })
  else expect(written.file).toBeUndefined()
  if (upper === comment) expect(text).toContain(comment.trim())
  if (lower !== undefined && filename !== json)
    expect(await readFile(path.join(panel.global, json), "utf8")).toBe(lower)
  expect((await panel.read()).sessionSync).toBe(!enabled)
})

for (const name of [json, jsonc]) {
  test.each(["{", "[]", "null", "true", '{"session_sync": null}', '{"session_sync": "true"}', '{"session_sync": 1}'])(
    `invalid ${name} (%s) disables the preference and leaves both files untouched`,
    async (invalid) => {
      const lower = name === json ? invalid : on
      const upper = name === jsonc ? invalid : off
      using panel = await fixture(lower, upper)
      const before = await panel.read()
      expect(before.sessionSync).toBeUndefined()
      expect(before.error).toBeUndefined()
      expect(before.project.text).toBe(off)
      expect((await panel.write(false)).ok).toBe(false)
      expect(await readFile(path.join(panel.global, json), "utf8")).toBe(lower)
      expect(await readFile(path.join(panel.global, jsonc), "utf8")).toBe(upper)
    },
  )
}

test("a stale document list does not redirect sync writes or replace the panel's raw global document", async () => {
  using panel = await fixture(off)
  await writeFile(path.join(panel.global, jsonc), comment)
  const result = await panel.write(true)
  expect(result.ok).toBe(true)
  expect(result.sessionSync).toBe(true)
  expect(result.file).toBeUndefined()
  const loaded = await panel.read()
  expect(loaded.sessionSync).toBe(true)
  expect(loaded.global.text).toBe(off)
})

test("an unreadable sibling is not treated as missing", async () => {
  using panel = await fixture(off)
  await mkdir(path.join(panel.global, jsonc))
  expect((await panel.read()).sessionSync).toBeUndefined()
  expect((await panel.write(true)).ok).toBe(false)
  expect(await readFile(path.join(panel.global, json), "utf8")).toBe(off)
})

test("the generic settings target cannot redirect sync reads or writes outside the server profile", async () => {
  using panel = await fixture(off)
  const other = path.join(root, "other")
  const file = path.join(other, jsonc)
  await mkdir(other)
  await writeFile(file, on)
  panel.entries.unshift({ type: "directory", path: other }, { type: "document", path: file })
  const loaded = await panel.read()
  expect(loaded.global).toEqual({ path: file, text: on })
  expect(loaded.sessionSync).toBe(false)
  const written = await panel.write(true)
  expect(written.sessionSync).toBe(true)
  expect(written.file).toBeUndefined()
  expect(await readFile(file, "utf8")).toBe(on)
  expect((await panel.read()).sessionSync).toBe(true)
})

test("invalid imports, nested edits, and project edits cannot write the preference", async () => {
  using panel = await fixture()
  for (const value of ["false", 1, null, undefined, [], {}]) expect((await panel.write(value)).ok).toBe(false)
  expect((await panel.write(true, "project")).ok).toBe(false)
  expect((await panel.write(true, "global", [{ path: ["session_sync", "enabled"], value: true }])).ok).toBe(false)
  expect(await readdir(panel.global)).toEqual([])
  expect((await panel.read()).project.text).toBe(off)
})

import { afterEach, expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { MigrationExtras } from "../src/migration/extras"
import { cleanup, machine } from "./lib/v1-machine"

afterEach(cleanup)

// A v1 history line as Kilo v1's TUI writes it: the input with its parts (a pasted text, a file with a line range, a
// pasted image, an agent and an MCP resource), each without the ids of a message part.
const v1Line = {
  input: "[Pasted ~3 lines] @src/a.ts#1-2 [Image 1] @explore @docs",
  mode: "normal",
  parts: [
    { type: "text", text: "one\ntwo\nthree", source: { text: { start: 0, end: 16, value: "[Pasted ~3 lines]" } } },
    {
      type: "file",
      mime: "text/plain",
      filename: "src/a.ts#1-2",
      url: "file:///work/src/a.ts?start=1&end=2",
      source: { type: "file", path: "src/a.ts", text: { start: 17, end: 30, value: "@src/a.ts#1-2" } },
    },
    {
      type: "file",
      mime: "image/png",
      filename: "image.png",
      url: "data:image/png;base64,AAAA",
      source: { type: "file", path: "image.png", text: { start: 31, end: 40, value: "[Image 1]" } },
    },
    { type: "agent", name: "explore", source: { start: 41, end: 49, value: "@explore" } },
    {
      type: "file",
      mime: "text/plain",
      filename: "docs",
      url: "docs://readme",
      source: {
        type: "resource",
        clientName: "docs",
        uri: "docs://readme",
        text: { start: 50, end: 55, value: "@docs" },
      },
    },
    { type: "text", text: "a text part without a source" },
  ],
}

const v2Line = {
  text: "[Pasted ~3 lines] @src/a.ts#1-2 [Image 1] @explore @docs",
  files: [
    {
      uri: "file:///work/src/a.ts?start=1&end=2",
      name: "src/a.ts#1-2",
      mention: { start: 17, end: 30, text: "@src/a.ts#1-2" },
      path: "src/a.ts",
    },
    {
      uri: "data:image/png;base64,AAAA",
      name: "image.png",
      mention: { start: 31, end: 40, text: "[Image 1]" },
      path: "image.png",
    },
  ],
  agents: [{ name: "explore", mention: { start: 41, end: 49, text: "@explore" } }],
  pasted: [{ text: "one\ntwo\nthree", source: { start: 0, end: 16, text: "[Pasted ~3 lines]" } }],
  mode: "normal" as const,
}

const lines = (text: string) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

test("a v1 prompt line becomes v2's prompt, and a v2 line stays as it is", () => {
  expect(MigrationExtras.historyEntry(v1Line)).toEqual({ value: v2Line, leftOut: 1 })
  expect(MigrationExtras.historyEntry(v2Line)).toEqual({ value: v2Line, leftOut: 0 })
  expect(MigrationExtras.historyEntry({ input: 1 })).toBeUndefined()
  expect(MigrationExtras.historyEntry("text")).toBeUndefined()
  expect(MigrationExtras.stashEntry({ ...v1Line, timestamp: 5 })).toEqual({
    value: { prompt: v2Line, timestamp: 5 },
    leftOut: 1,
  })
  expect(MigrationExtras.stashEntry({ prompt: v2Line, timestamp: 5 })).toEqual({
    value: { prompt: v2Line, timestamp: 5 },
    leftOut: 0,
  })
  expect(MigrationExtras.stashEntry(v1Line)).toBeUndefined()
})

test("the history is read from v1's fallback state folder and written where v2's TUI reads it, once", async () => {
  const box = await machine()
  const fallback = path.join(box.paths.data, "state")
  await mkdir(fallback, { recursive: true })
  const many = Array.from({ length: 60 }, (_, index) => JSON.stringify({ ...v1Line, input: `prompt ${index}` }))
  await writeFile(path.join(fallback, "prompt-history.jsonl"), [...many, "{not json"].join("\n") + "\n")
  // A v2 TUI that ran before the move wrote its own line to v2's file.
  const early = { text: "written by v2", pasted: [] }
  await writeFile(path.join(box.paths.state, "prompt-history.jsonl"), JSON.stringify(early) + "\n")

  const result = await MigrationExtras.prompts(box.paths, "history")
  expect(result?.count).toBe(60)
  expect(result?.detail).toContain("1 unreadable lines")
  const written = lines(await readFile(path.join(box.paths.state, "prompt-history.jsonl"), "utf8"))
  // The last 50, v1's first and the v2 TUI's own line after them; every line in v2's format.
  expect(written).toHaveLength(50)
  expect(written.at(-1)).toEqual(early)
  expect(written.at(-2).text).toBe("prompt 59")
  expect(written.every((line) => typeof line.text === "string" && Array.isArray(line.pasted))).toBe(true)
  // v1's fallback file is left as it was; the backup has it too.
  expect(await readFile(path.join(fallback, "prompt-history.jsonl"), "utf8")).toContain('"input":"prompt 0"')

  const again = await readFile(path.join(box.paths.state, "prompt-history.jsonl"), "utf8")
  await MigrationExtras.prompts(box.paths, "history")
  expect(await readFile(path.join(box.paths.state, "prompt-history.jsonl"), "utf8")).toBe(again)
})

test("the stash in the XDG state folder is converted in place; nothing happens without one", async () => {
  const box = await machine()
  expect(await MigrationExtras.prompts(box.paths, "stash")).toBeUndefined()
  await writeFile(
    path.join(box.paths.state, "prompt-stash.jsonl"),
    JSON.stringify({ input: v1Line.input, parts: v1Line.parts, timestamp: 7 }) + "\n",
  )
  expect(await MigrationExtras.prompts(box.paths, "stash")).toEqual({
    count: 1,
    detail: "1 MCP resource attachments, which v2 prompts can't hold, were left out (their text stays).",
  })
  const { mode: _, ...prompt } = v2Line
  expect(lines(await readFile(path.join(box.paths.state, "prompt-stash.jsonl"), "utf8"))).toEqual([
    { prompt, timestamp: 7 },
  ])
})

test("tui.json, tui.jsonc over it, and kv.json from the fallback folder become cli.json", async () => {
  const box = await machine()
  await writeFile(
    path.join(box.paths.config, "tui.json"),
    JSON.stringify({ theme: "kilo", scroll_speed: 2, keybinds: { leader: "ctrl+x" } }),
  )
  await writeFile(
    path.join(box.paths.config, "tui.jsonc"),
    '{\n  // set by the settings screen\n  "theme": "dracula",\n}\n',
  )
  await mkdir(path.join(box.paths.data, "state"), { recursive: true })
  await writeFile(path.join(box.paths.data, "state", "kv.json"), JSON.stringify({ theme_mode_lock: "dark" }))
  const result = await MigrationExtras.tuiConfig(box.paths)
  const cli = JSON.parse(await readFile(path.join(box.paths.config, "cli.json"), "utf8"))
  expect(cli).toMatchObject({
    theme: { name: "dracula", mode: "dark" },
    scroll: { speed: 2 },
    keybinds: { leader: "ctrl+x" },
  })
  expect(cli.$schema).toBeString()
  expect(result?.count).toBe(4)
  // The v1 files are left as they are.
  expect(await readFile(path.join(box.paths.config, "tui.jsonc"), "utf8")).toContain("dracula")
})

test("an existing cli.json keeps every setting and its comments, and only gets what it lacks", async () => {
  const box = await machine()
  await writeFile(path.join(box.paths.config, "tui.jsonc"), JSON.stringify({ theme: "dracula", scroll_speed: 3 }))
  const existing = '{\n  // mine\n  "theme": { "name": "kilo" }\n}\n'
  await writeFile(path.join(box.paths.config, "cli.json"), existing)
  expect(await MigrationExtras.tuiConfig(box.paths)).toEqual({ count: 1 })
  const text = await readFile(path.join(box.paths.config, "cli.json"), "utf8")
  expect(text).toContain("// mine")
  expect(JSON.parse(text.replace("// mine", ""))).toMatchObject({ theme: { name: "kilo" }, scroll: { speed: 3 } })
  expect(await MigrationExtras.tuiConfig(box.paths)).toEqual({ count: 0 })
  expect(await readFile(path.join(box.paths.config, "cli.json"), "utf8")).toBe(text)

  const none = await machine()
  expect(await MigrationExtras.tuiConfig(none.paths)).toBeUndefined()
})

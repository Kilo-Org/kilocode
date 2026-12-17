// The Kilo v1 files the move converts beside the sessions (host composition, rung 2): the TUI prompt history and stash,
// and the global TUI config. v2 reads none of them as Kilo v1 writes them:
// - v2's TUI keeps the prompt history and stash at the same path as v1, in another line format, and drops every line
//   it can't read (packages/tui/src/prompt/history.tsx, stash.tsx); it never looks in v1's fallback state folder.
// - v2's one-time TUI config migration (packages/cli/src/config/migrate.ts) reads only `tui.json` and the state
//   folder's `kv.json`, and only while `cli.json` doesn't exist. Kilo v1 also reads `tui.jsonc` (and writes it from
//   its settings screens) and may keep `kv.json` in its fallback state folder.
// Each conversion can run again: a converted file reads as v2 already, and the TUI config only adds what is missing.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "The Kilo v1 files beside the sessions".
export * as MigrationExtras from "./extras"

import { NodeServices } from "@effect/platform-node"
import { ConfigMigration } from "@opencode/cli/config/migrate"
import { Effect } from "effect"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MigrationItems } from "./items"

export type Paths = {
  readonly data: string
  readonly config: string
  readonly state: string
  /** Kilo Desktop's own state folders the move works on too (./bind). */
  readonly desktop?: readonly string[]
}

/** What a conversion did: the lines or keys it wrote, and a note on what it left out. */
export type Result = {
  readonly count: number
  readonly detail?: string
  /** Values Kilo v2 already had differently, which the move kept: the report lists them as `v2_value_kept`. */
  readonly kept?: { readonly count: number; readonly sessions?: readonly string[]; readonly paths?: readonly string[] }
}

/** The prompt files of the TUI, at the same path in v1 and v2. */
export const promptFiles = { history: "prompt-history.jsonl", stash: "prompt-stash.jsonl" } as const

/** v2's TUI keeps the last 50 entries of each file. */
const MAX_ENTRIES = 50

/**
 * The file Kilo v1 used for `name` in its state folder. v1 keeps its state in the fallback `<data>/state` once that
 * folder exists (it is sticky), so a file there wins; otherwise the XDG state folder's.
 */
export function v1StateFile(paths: Paths, name: string) {
  const fallback = path.join(MigrationItems.legacyState(paths.data), name)
  if (existsSync(fallback)) return fallback
  const preferred = path.join(paths.state, name)
  return existsSync(preferred) ? preferred : undefined
}

/** Converts the prompt history (`history`) or stash (`stash`) into v2's format, in v2's state folder. */
export async function prompts(paths: Paths, kind: keyof typeof promptFiles): Promise<Result | undefined> {
  const name = promptFiles[kind]
  const source = v1StateFile(paths, name)
  if (!source) return undefined
  const target = path.join(paths.state, name)
  const convert = kind === "history" ? historyEntry : stashEntry
  const read = (lines: string) => lines.split("\n").filter((line) => line.trim() !== "")
  const lines = read(await readFile(source, "utf8"))
  const converted = lines.map((line) => convert(parseLine(line)))
  const kept = converted.filter((entry) => entry !== undefined)
  // Entries a v2 TUI already wrote to v2's file, when v1 used its fallback folder, stay after v1's.
  const existing =
    source === target || !existsSync(target)
      ? []
      : read(await readFile(target, "utf8"))
          .map((line) => convert(parseLine(line)))
          .filter((entry) => entry !== undefined)
  const seen = new Set(kept.map((entry) => JSON.stringify(entry.value)))
  const entries = [...kept, ...existing.filter((entry) => !seen.has(JSON.stringify(entry.value)))].slice(-MAX_ENTRIES)
  await writeAtomic(
    target,
    entries.map((entry) => JSON.stringify(entry.value)).join("\n") + (entries.length ? "\n" : ""),
  )
  const unreadable = converted.length - kept.length
  const leftOut = kept.reduce((sum, entry) => sum + entry.leftOut, 0)
  const notes = [
    unreadable ? `${unreadable} unreadable lines were left out` : undefined,
    leftOut
      ? `${leftOut} MCP resource attachments, which v2 prompts can't hold, were left out (their text stays)`
      : undefined,
  ].filter((note) => note !== undefined)
  return { count: kept.length, ...(notes.length ? { detail: notes.join("; ") + "." } : {}) }
}

/**
 * Converts Kilo v1's global TUI config (`tui.json`, then `tui.jsonc` over it, as v1 merges them) and its TUI key/value
 * state (`kv.json`) into `cli.json` with upstream's own v1 conversion. When `cli.json` exists (a v2 TUI may have run its
 * own one-time migration before the move), only the settings it doesn't have are added.
 */
export async function tuiConfig(paths: Paths): Promise<Result | undefined> {
  const configs = ["tui.json", "tui.jsonc"].map((name) => path.join(paths.config, name)).filter(existsSync)
  const kvFile = v1StateFile(paths, "kv.json")
  if (configs.length === 0 && !kvFile) return undefined
  const legacy = (await Promise.all(configs.map(readJsonc))).reduce<Record<string, unknown>>(
    (merged, value) => (value ? mergeDeep(merged, value) : merged),
    {},
  )
  const work = await mkdtemp(path.join(os.tmpdir(), "kilo-tui-config-"))
  try {
    await mkdir(path.join(work, "config"))
    await mkdir(path.join(work, "state"))
    await writeFile(path.join(work, "config", "tui.json"), JSON.stringify(legacy))
    if (kvFile) await writeFile(path.join(work, "state", "kv.json"), await readFile(kvFile))
    const draft = path.join(work, "cli.json")
    await Effect.runPromise(
      ConfigMigration.run({ file: draft, config: path.join(work, "config"), state: path.join(work, "state") }).pipe(
        Effect.provide(NodeServices.layer),
      ),
    )
    if (!existsSync(draft)) return { count: 0 }
    const converted = (await readJsonc(draft)) ?? {}
    const target = path.join(paths.config, "cli.json")
    if (!existsSync(target)) {
      await writeAtomic(target, await readFile(draft, "utf8"))
      return { count: leaves(converted).filter((leaf) => leaf.path[0] !== "$schema").length }
    }
    const text = await readFile(target, "utf8")
    const current = await readJsonc(target)
    if (!current) return { count: 0, detail: `${target} can't be read, so nothing was added to it.` }
    const missing = leaves(converted).filter((leaf) => !has(current, leaf.path))
    const updated = missing.reduce(
      (result, leaf) =>
        applyEdits(
          result,
          modify(result, leaf.path, leaf.value, { formattingOptions: { tabSize: 2, insertSpaces: true } }),
        ),
      text,
    )
    if (updated !== text) await writeAtomic(target, updated)
    return { count: missing.filter((leaf) => leaf.path[0] !== "$schema").length }
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// --- prompt lines

type Mention = { start: number; end: number; text: string }
type PromptInfo = {
  text: string
  files?: { uri: string; name?: string; mention?: Mention; path?: string }[]
  agents?: { name: string; mention?: Mention }[]
  pasted: { text: string; source: Mention }[]
  mode?: "normal" | "shell"
}
type Converted<A> = { readonly value: A; readonly leftOut: number }

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** A history line: v2's `PromptInfo` as it is, or v1's `{ input, parts, mode }` converted. */
export function historyEntry(value: unknown): Converted<PromptInfo> | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.text === "string" && Array.isArray(value.pasted)) return { value: value as PromptInfo, leftOut: 0 }
  if (typeof value.input !== "string" || !Array.isArray(value.parts)) return undefined
  const parts = value.parts.filter(isRecord)
  const files = parts.filter((part) => part.type === "file" && typeof part.url === "string")
  const resources = files.filter((part) => isRecord(part.source) && part.source.type === "resource")
  const prompt: PromptInfo = {
    text: value.input,
    files: files.filter((part) => !resources.includes(part)).map(file),
    agents: parts.filter((part) => part.type === "agent" && typeof part.name === "string").map(agent),
    pasted: parts
      .filter((part) => part.type === "text" && typeof part.text === "string" && isRecord(part.source))
      .flatMap((part) => {
        const source = mention((part.source as Record<string, unknown>).text)
        return source ? [{ text: part.text as string, source }] : []
      }),
    ...(value.mode === "normal" || value.mode === "shell" ? { mode: value.mode } : {}),
  }
  return { value: prompt, leftOut: resources.length }
}

/** A stash line: v2's `{ prompt, timestamp }` as it is, or v1's `{ input, parts, timestamp }` converted. */
export function stashEntry(value: unknown): Converted<{ prompt: PromptInfo; timestamp: number }> | undefined {
  if (!isRecord(value) || typeof value.timestamp !== "number") return undefined
  const timestamp = value.timestamp
  const prompt = historyEntry("prompt" in value ? value.prompt : value)
  if (!prompt) return undefined
  return { value: { prompt: withoutTimestamp(prompt.value), timestamp }, leftOut: prompt.leftOut }
}

function withoutTimestamp(prompt: PromptInfo & { timestamp?: unknown }): PromptInfo {
  const { timestamp: _, ...rest } = prompt
  return rest
}

function file(part: Record<string, unknown>) {
  const source = isRecord(part.source) ? part.source : undefined
  const found = mention(source?.text)
  return {
    uri: part.url as string,
    ...(typeof part.filename === "string" ? { name: part.filename } : {}),
    ...(found ? { mention: found } : {}),
    ...(source?.type === "file" && typeof source.path === "string" ? { path: source.path } : {}),
  }
}

function agent(part: Record<string, unknown>) {
  const found = mention(part.source)
  return { name: part.name as string, ...(found ? { mention: found } : {}) }
}

/** v1's `{ start, end, value }` as v2's mention `{ start, end, text }`. */
function mention(value: unknown): Mention | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.start !== "number" || typeof value.end !== "number" || typeof value.value !== "string")
    return undefined
  return { start: value.start, end: value.end, text: value.value }
}

// --- TUI config

async function readJsonc(file: string) {
  const errors: ParseError[] = []
  const value: unknown = parse(await readFile(file, "utf8").catch(() => ""), errors, { allowTrailingComma: true })
  return errors.length === 0 && isRecord(value) ? value : undefined
}

/** Every value under `value` that is not a plain object, with its path; arrays count as values. */
function leaves(value: Record<string, unknown>, prefix: string[] = []): { path: string[]; value: unknown }[] {
  return Object.entries(value).flatMap(([key, item]) =>
    isRecord(item) && Object.keys(item).length > 0
      ? leaves(item, [...prefix, key])
      : [{ path: [...prefix, key], value: item }],
  )
}

/** Whether `value` sets `path`, or a value that isn't an object on the way to it (which then wins as a whole). */
function has(value: Record<string, unknown>, keys: string[]): boolean {
  const [key, ...rest] = keys
  if (key === undefined || !(key in value)) return false
  const item = value[key]
  if (rest.length === 0 || !isRecord(item)) return true
  return has(item, rest)
}

/** Merges `over` into `base` as Kilo v1 merges its TUI config files: objects deeply, every other value replaced. */
function mergeDeep(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  return Object.entries(over).reduce<Record<string, unknown>>((merged, [key, value]) => {
    const current = merged[key]
    return { ...merged, [key]: isRecord(current) && isRecord(value) ? mergeDeep(current, value) : value }
  }, base)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function writeAtomic(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, text, { mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

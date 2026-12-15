export * as Scratchpad from "./scratchpad"

import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import type { Session } from "@opencode/schema/session"
import { SessionID } from "@opencode/schema/session-id"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Effect, Stream } from "effect"
import fs from "node:fs"
import path from "node:path"
import { MUTATION_TOOLS, mutationTargets } from "./guard"

const DIR = "scratchpads"
const AGENTS_FILE = "AGENTS.md"
const SKILLS_DIR = "skills"
const MAX_AGENTS_BYTES = 32 * 1024
const MAX_SKILL_BYTES = 8 * 1024
const MAX_SKILL_ENTRIES = 256
const MAX_SKILLS = 32
const SAFE_ID = /^[A-Za-z0-9_-]+$/
const MAX_ANCESTORS = 16

export interface EpicSkill {
  readonly name: string
  readonly description: string
  readonly file: string
}

export type SessionEntry = Pick<Session.Info, "id" | "parentID" | "metadata">

export type SessionLookup = (sessionID: SessionID) => Effect.Effect<SessionEntry | undefined>

export interface Resolved {
  readonly id: string
  readonly dir: string
  readonly owner: boolean
}

/** Root directory holding per-epic temporary scratchpad folders. */
export function root(data: string) {
  return path.join(data, DIR)
}

/** Permission glob covering all epic scratchpad folders under `data`. */
export function pattern(data: string) {
  return path.join(data, DIR, "*")
}

/** Scratchpad directory for one epic ID, or undefined when the ID is not a safe directory name. */
export function directory(data: string, id: string) {
  if (!SAFE_ID.test(id)) return undefined
  return path.join(data, DIR, id)
}

// A symlink at either level would make a different folder the trusted root for every relative check.
function safeDirectory(dir: string, allowMissing = false) {
  return [path.dirname(dir), dir].every(
    (part) => fs.lstatSync(part, { throwIfNoEntry: false })?.isDirectory() ?? allowMissing,
  )
}

/** Creates the scratchpad folder if it does not exist yet. */
export function ensure(dir: string) {
  if (!safeDirectory(dir, true)) return false
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
  return true
}

/** Removes the scratchpad folder of one epic session. Returns true when a folder existed and was removed. */
export function remove(data: string, id: string): boolean {
  const dir = directory(data, id)
  if (!dir || !safeDirectory(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

/**
 * Agent Manager creates the folder at delegation time and links workers via session metadata.
 * Walk `parentID` so native subagents can use their parent's folder too.
 */
export const resolve = Effect.fn("Scratchpad.resolve")(function* (input: {
  readonly lookup: SessionLookup
  readonly data: string
  readonly sessionID: SessionID
}): Effect.fn.Return<Resolved | undefined> {
  const seen = new Set<string>()
  let cursor: SessionID | undefined = input.sessionID

  for (let depth = 0; cursor && depth < MAX_ANCESTORS && !seen.has(cursor); depth++) {
    seen.add(cursor)
    const info: SessionEntry | undefined = yield* input.lookup(cursor)
    const explicit = readMetadataId(info?.metadata)
    if (explicit) return make(input.data, explicit, input.sessionID, true)

    const existing = make(input.data, cursor, input.sessionID)
    if (existing) return existing

    cursor = info?.parentID
  }
  return undefined
})

/** Keep the workflow in the on-demand skill. Only active collaborators need the path. */
export function instructions(resolved: Resolved) {
  const peers = resolved.owner ? "every child agent you start" : "your parent session and sibling agents"
  return `Shared scratchpad: ${resolved.dir}\nTemporary, outside the repository, shared with ${peers}. Use separate files for parallel edits.`
}

/** Loads `<dir>/AGENTS.md` when present inside `dir`, capping size so one file cannot flood child contexts. */
export function readAgentsFile(dir: string): string | undefined {
  const file = path.join(dir, AGENTS_FILE)
  if (!safeDirectory(dir) || !isInsideReal(dir, file)) return undefined
  const prefix = readPrefix(file, MAX_AGENTS_BYTES)
  if (!prefix?.text) return undefined
  const notice = prefix.truncated ? `\n\n[Truncated at 32 KiB. Read ${file} directly if needed.]` : ""
  return `Instructions from: ${file}\n${prefix.text}${notice}`
}

function readPrefix(file: string, limit: number) {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || !stat.size) return
  const buffer = Buffer.alloc(Math.min(limit, stat.size))
  const fd = fs.openSync(file, "r")
  try {
    const size = fs.readSync(fd, buffer)
    const truncated = size < stat.size
    // Streaming decoding drops a partial UTF-8 character at the byte limit.
    const text = new TextDecoder().decode(buffer.subarray(0, size), { stream: truncated }).trim()
    return { text, truncated }
  } finally {
    fs.closeSync(fd)
  }
}

/** Scans `<dir>/skills/` for `<name>/SKILL.md` and flat `<name>.md` epic-only skills. */
export function discoverSkills(dir: string): EpicSkill[] {
  const skillsRoot = path.join(dir, SKILLS_DIR)
  if (!safeDirectory(dir) || !isInsideReal(dir, skillsRoot)) return []
  if (!fs.statSync(skillsRoot, { throwIfNoEntry: false })?.isDirectory()) return []
  const found: EpicSkill[] = []
  for (const entry of skillEntries(skillsRoot)) {
    if (found.length >= MAX_SKILLS) break
    const candidate = resolveSkillCandidate(dir, skillsRoot, entry)
    if (!candidate) continue
    const parsed = parseSkillFile(candidate.file, candidate.fallbackName)
    if (parsed) found.push(parsed)
  }
  return found
}

function skillEntries(dir: string) {
  const entries: fs.Dirent[] = []
  const handle = fs.opendirSync(dir)
  try {
    while (entries.length < MAX_SKILL_ENTRIES) {
      const entry = handle.readSync()
      if (!entry) break
      entries.push(entry)
    }
  } finally {
    handle.closeSync()
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

/** Renders discovered epic-only skills as a compact read-on-demand index. */
export function formatSkills(skills: readonly EpicSkill[]): string {
  return [
    "Shared scratchpad skills (use `read` on a path when relevant):",
    ...skills.map((skill) => `- ${skill.name} (${skill.file}): ${skill.description}`),
  ].join("\n")
}

/** Installs shared scratchpad context, edit scoping and deletion cleanup. */
export const install = Effect.fn("Scratchpad.install")(function* (ctx: Context, global: Global.Interface, swarm: boolean) {
  const lookup: SessionLookup = (sessionID) =>
    ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))

  const baseRoot = root(global.data)

  yield* ctx.session.hook("context", (event) =>
    Effect.gen(function* () {
      if (!swarm) return
      const resolved = yield* resolve({
        lookup,
        data: global.data,
        sessionID: event.sessionID,
      })
      if (!resolved) return
      const ready = yield* Effect.sync(() => ensure(resolved.dir)).pipe(
        Effect.catchCause((cause) => Effect.logWarning("failed to create epic scratchpad directory", { cause })),
      )
      if (!ready) return
      event.system.push({ type: "text", text: instructions(resolved) })
      const extras = yield* Effect.sync(() => ({
        agents: readAgentsFile(resolved.dir),
        skills: discoverSkills(resolved.dir),
      })).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to read epic scratchpad instructions or skills", { cause }).pipe(
            Effect.as({ agents: undefined, skills: [] as EpicSkill[] }),
          ),
        ),
      )
      if (extras.agents) event.system.push({ type: "text", text: extras.agents })
      if (extras.skills.length > 0) event.system.push({ type: "text", text: formatSkills(extras.skills) })
    }),
  )

  // Scope only structured file edits to scratchpads. A coordinating agent can still edit its own checkout.
  yield* ctx.tool.hook("execute.before", (event) => {
    if (!MUTATION_TOOLS.has(event.tool)) return Effect.void
    const targets = mutationTargets(event.tool, event.input, ctx.location.directory).filter((target) =>
      inScratchpads(baseRoot, target),
    )
    if (!targets.length) return Effect.void
    return Effect.gen(function* () {
      const resolved = yield* resolve({ lookup, data: global.data, sessionID: event.sessionID })
      if (resolved && targets.every((target) => isInsideReal(resolved.dir, target))) return
      return yield* new Tool.Error({
        message: resolved
          ? `Cannot edit another session's scratchpad. Use ${resolved.dir}.`
          : "This session has no shared scratchpad.",
      })
    })
  })

  yield* ctx.event.subscribe({ types: ["session.deleted"] }).pipe(
    Stream.runForEach((event) =>
      Effect.sync(() => remove(global.data, event.data.sessionID)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to clean up epic scratchpad directory", {
            sessionID: event.data.sessionID,
            cause,
          }),
        ),
      ),
    ),
    Effect.forkScoped({ startImmediately: true }),
  )
})

/** Ensures a scratchpad folder exists for the caller's epic when starting Agent Manager child sessions. */
export const ensureForStart = Effect.fn("Scratchpad.ensureForStart")(function* (input: {
  readonly lookup: SessionLookup
  readonly data: string
  readonly sessionID: SessionID
}) {
  const existing = yield* resolve({ lookup: input.lookup, data: input.data, sessionID: input.sessionID })
  const dir = existing?.dir ?? directory(input.data, input.sessionID)
  if (!dir) return
  yield* Effect.sync(() => ensure(dir)).pipe(
    Effect.catchCause((cause) => Effect.logWarning("failed to ensure epic scratchpad directory", { dir, cause })),
  )
})

function make(data: string, id: string, sessionID: SessionID, allowMissing = false): Resolved | undefined {
  const dir = directory(data, id)
  if (!dir || !safeDirectory(dir, allowMissing)) return undefined
  return { id, dir, owner: id === sessionID }
}

function readMetadataId(metadata: Record<string, unknown> | undefined): string | undefined {
  const value = metadata?.[KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]
  if (typeof value !== "string" || !SAFE_ID.test(value)) return undefined
  return value
}

function inScratchpads(baseRoot: string, target: string): boolean {
  if (FSUtil.contains(baseRoot, target)) return true
  if (!fs.lstatSync(baseRoot, { throwIfNoEntry: false })?.isDirectory()) return false
  const existing = nearestExisting(target)
  return existing !== undefined && FSUtil.contains(real(baseRoot), real(existing))
}

/** Verifies `target` stays inside `ownDir` lexically and after following symlinks on the nearest existing ancestor. */
function isInsideReal(ownDir: string, target: string): boolean {
  if (!FSUtil.contains(ownDir, target)) return false
  if (!fs.existsSync(ownDir)) return true
  const existing = nearestExisting(target)
  return existing !== undefined && FSUtil.contains(real(ownDir), real(existing))
}

function nearestExisting(target: string): string | undefined {
  let current = target
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return current
}

function real(target: string): string {
  return fs.existsSync(target) ? fs.realpathSync(target) : target
}

function resolveSkillCandidate(
  dir: string,
  skillsRoot: string,
  entry: fs.Dirent,
): { file: string; fallbackName: string } | undefined {
  if (entry.isDirectory()) {
    const file = path.join(skillsRoot, entry.name, "SKILL.md")
    if (!isInsideReal(dir, file)) return undefined
    return { file, fallbackName: entry.name }
  }
  if (!entry.isFile() || !entry.name.endsWith(".md")) return undefined
  const file = path.join(skillsRoot, entry.name)
  if (!isInsideReal(dir, file)) return undefined
  return { file, fallbackName: entry.name.slice(0, -3) }
}

function parseSkillFile(file: string, fallbackName: string): EpicSkill | undefined {
  const raw = readPrefix(file, MAX_SKILL_BYTES)?.text
  if (!raw) return undefined
  const meta = parseFrontmatter(raw)
  const name = meta.name?.trim() || fallbackName
  const description = meta.description?.trim() || firstSummaryLine(meta.body) || "Epic-specific skill."
  return { name: shorten(name, 64), description: shorten(description, 200), file }
}

function shorten(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return { body: /^---\r?\n/.test(raw) ? "" : raw }
  let name: string | undefined
  let description: string | undefined
  for (const line of match[1]!.split(/\r?\n/)) {
    const pair = line.match(/^(name|description)\s*:\s*(.+)$/)
    if (!pair) continue
    const value = stripQuotes(pair[2]!.trim())
    if (pair[1] === "name") name = value
    if (pair[1] === "description") description = value
  }
  return { name, description, body: match[2] ?? "" }
}

function stripQuotes(value: string): string {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  )
    return value.slice(1, -1)
  return value
}

function firstSummaryLine(body: string): string | undefined {
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    return trimmed
  }
  return undefined
}

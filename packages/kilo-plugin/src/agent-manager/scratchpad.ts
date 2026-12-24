export * as Scratchpad from "./scratchpad"

import { SkillFile } from "@opencode/core/config/plugin/skill-file"
import { FileAccess } from "@opencode/core/file-access"
import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import type { Session } from "@opencode/schema/session"
import { SessionID } from "@opencode/schema/session-id"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { directory, root, safeDirectory, validId } from "@opencode/util/kilocode/scratchpad"
import { Effect, Option, Stream } from "effect"
import fs from "node:fs"
import path from "node:path"
import { managedRoot, swarmWorktreesEnabled, tabSource } from "./enabled"
import { guard } from "./guard"

export { directory, root }

const AGENTS_FILE = "AGENTS.md"
const SKILLS_DIR = "skills"
const MAX_AGENTS_BYTES = 32 * 1024
const MAX_SKILL_BYTES = 8 * 1024
const MAX_SKILL_ENTRIES = 256
const MAX_SKILLS = 32
const MAX_ANCESTORS = 16

export interface EpicSkill {
  readonly name: string
  readonly description: string
  readonly file: string
}

export type SessionEntry = Pick<Session.Info, "id" | "parentID" | "metadata" | "fork" | "location" | "projectID" | "time">

export type SessionLookup = (sessionID: SessionID) => Effect.Effect<SessionEntry | undefined>

export interface Resolved {
  readonly id: string
  readonly dir: string
  readonly owner: boolean
}

/** Permission glob covering all epic scratchpad folders under `data`. */
export function pattern(data: string) {
  return path.join(root(data), "*")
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
 * A managed root can write its first note before delegation. Workers use the
 * explicit link instead, and native subagents can inherit an existing folder.
 */
export const resolve = Effect.fn("Scratchpad.resolve")(function* (input: {
  readonly lookup: SessionLookup
  readonly data: string
  readonly sessionID: SessionID
  readonly planning?: boolean
}): Effect.fn.Return<Resolved | undefined> {
  const seen = new Set<string>()
  let cursor: SessionID | undefined = input.sessionID

  for (let depth = 0; cursor && depth < MAX_ANCESTORS && !seen.has(cursor); depth++) {
    seen.add(cursor)
    const info: SessionEntry | undefined = yield* input.lookup(cursor)
    const source = info && tabSource(info)
    if (info && source) return yield* sharedTab(input, info, source)
    const explicit = readMetadataId(info?.metadata)
    if (explicit) return make(input.data, explicit, input.sessionID, true)

    const planning = input.planning && cursor === input.sessionID && info && managedRoot(info)
    const existing = make(input.data, cursor, input.sessionID, planning)
    if (existing) return existing

    cursor = info?.parentID
  }
  return undefined
})

const sharedTab = Effect.fn("Scratchpad.sharedTab")(function* (
  input: { lookup: SessionLookup; data: string; sessionID: SessionID },
  tab: SessionEntry,
  source: SessionID,
) {
  if (!swarmWorktreesEnabled() || tab.time.archived || source === tab.id) return
  const owner = yield* input.lookup(source)
  if (!owner || owner.parentID || owner.time.archived || tabSource(owner) || readMetadataId(owner.metadata)) return
  if (owner.projectID !== tab.projectID || owner.location.directory !== tab.location.directory) return
  // A tab can use the established folder but must never recreate a cleaned-up Swarm.
  return make(input.data, source, input.sessionID)
})

/** Keep the workflow in the on-demand skill. */
export function instructions(resolved: Resolved) {
  const peers = resolved.owner ? "your workers and shared tabs" : "the coordinator and other agents in this Swarm"
  return [
    `Shared scratchpad: ${resolved.dir}`,
    `Temporary, outside the repository, shared with ${peers}. Reuse relevant facts, decisions, prompts and scripts. Use separate files for parallel edits.`,
    "Everyone sharing this folder automatically receives its root AGENTS.md instructions and a list of shared skills (skills/<name>/SKILL.md or skills/<name>.md). Use read on a skill's path when relevant.",
  ].join("\n")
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
export const install = Effect.fn("Scratchpad.install")(function* (
  ctx: Context,
  global: Global.Interface,
  swarm: boolean,
) {
  const lookup: SessionLookup = (sessionID) =>
    ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))

  const baseRoot = root(global.data)
  // The supervisor supplies Location services outside the plugin's global requirements.
  const access = yield* Effect.serviceOption(FileAccess.Service)
  if (Option.isNone(access)) return yield* Effect.die(new Error("Agent Manager requires FileAccess"))

  yield* ctx.session.hook("context", (event) =>
    Effect.gen(function* () {
      if (!swarm) return
      const resolved = yield* resolve({
        lookup,
        data: global.data,
        sessionID: event.sessionID,
        planning: true,
      })
      if (!resolved) return
      if (resolved.owner && !fs.existsSync(resolved.dir)) {
        event.system.push({
          type: "text",
          text: `Shared scratchpad: ${resolved.dir}\nOptional session notes before delegation. The first write creates the folder. Future workers share it. Respect your mode's write restrictions.`,
        })
        return
      }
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

  // A path sent by a peer still has to belong to this session's scratchpad.
  yield* ctx.tool.hook("execute.before", (event) =>
    Effect.gen(function* () {
      const checked = yield* guard(access.value, event.tool, event.input, swarm)
      if (!checked) return
      const targets = checked.paths.filter((target) => inScratchpads(baseRoot, target))
      if (!targets.length) return
      const resolved = yield* resolve({ lookup, data: global.data, sessionID: event.sessionID, planning: swarm })
      if (resolved && targets.every((target) => isInsideReal(resolved.dir, target))) return
      return yield* new Tool.Error({
        message: resolved
          ? `Cannot ${checked.read ? "read" : "edit"} another session's scratchpad. Use ${resolved.dir}.`
          : "This session has no shared scratchpad.",
      })
    }),
  )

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
  return validId(value) ? value : undefined
}

function contains(dir: string, target: string) {
  return process.platform === "darwin"
    ? FSUtil.contains(dir.toLowerCase(), target.toLowerCase())
    : FSUtil.contains(dir, target)
}

export function inScratchpads(baseRoot: string, target: string): boolean {
  if (contains(baseRoot, target)) return true
  if (!fs.lstatSync(baseRoot, { throwIfNoEntry: false })?.isDirectory()) return false
  const existing = nearestExisting(target)
  return existing !== undefined && contains(real(baseRoot), real(existing))
}

export function isMarkdown(dir: string, file: string) {
  const markdown = /\.(md|mdx|markdown)$/i
  try {
    if (!safeDirectory(dir) || !markdown.test(file) || !isInsideReal(dir, file)) return false
    const resolved = fs.realpathSync(file)
    if (!markdown.test(resolved) || !fs.statSync(resolved).isFile()) return false
    fs.accessSync(resolved, fs.constants.R_OK)
    return true
  } catch {
    return false
  }
}

/** Verifies `target` stays inside `ownDir` lexically and after following symlinks on the nearest existing ancestor. */
function isInsideReal(ownDir: string, target: string): boolean {
  if (!contains(ownDir, target)) return false
  if (!fs.existsSync(ownDir)) return true
  const existing = nearestExisting(target)
  return existing !== undefined && contains(real(ownDir), real(existing))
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
  const parsed = hasMalformedFrontmatter(raw) ? undefined : SkillFile.parse(path.dirname(file), file, raw)
  const skill = parsed?._tag === "Parsed" ? parsed.skill : undefined
  const name = skill?.name.trim() || fallbackName
  const description = skill?.description?.trim() || firstSummaryLine(skill?.content ?? "") || "Epic-specific skill."
  return { name: shorten(name, 64), description: shorten(description, 200), file }
}

// Unclosed frontmatter is parsed as data by gray-matter, but scratchpad skills treat it as malformed.
function hasMalformedFrontmatter(raw: string) {
  return /^---\r?\n/.test(raw) && !/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.test(raw)
}

function shorten(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function firstSummaryLine(body: string) {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("#"))
}

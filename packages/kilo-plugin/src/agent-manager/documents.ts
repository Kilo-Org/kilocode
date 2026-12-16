export * as SwarmDocuments from "./documents"

import type { Context } from "@opencode/plugin/effect/plugin"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { KiloPlanRpc } from "@opencode/schema/kilocode/plan"
import type { Session } from "@opencode/schema/session"
import { SessionID } from "@opencode/schema/session-id"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { safeDirectory } from "@opencode/util/kilocode/scratchpad"
import { Effect, Schema } from "effect"
import path from "node:path"
import { PlanFile } from "../plan/plan-file"
import { Scratchpad } from "./scratchpad"

const PLAN = "swarm:plan"
const NOTES = "swarm:notes/"
const MAX_ENTRIES = 256
const MAX_DOCS = 12
const MAX_BYTES = 4096

type Lookup = (id: SessionID) => Effect.Effect<Session.Info | undefined>
type Group = { dir: string; owner: SessionID; member: boolean }

export const key = (id: SessionID) => `finalized/${id}`

// Keep a single pointer even before delegation creates a scratchpad. Never read a pointer from a peer-writable file.
export function remember(ctx: Context, data: string, sessionID: SessionID, file: string) {
  const saved = PlanFile.shareable(file, ctx.location, data)
  return saved ? ctx.storage.set(key(sessionID), saved) : ctx.storage.remove(key(sessionID))
}

/** Scratchpad guests may see their notes, but sharing a folder alone does not make them Swarm workers. */
const group = Effect.fn(function* (ctx: Context, lookup: Lookup, data: string, sessionID: SessionID) {
  const session = yield* lookup(sessionID)
  if (
    !session ||
    session.projectID !== ctx.location.project.id ||
    session.location.directory !== ctx.location.directory
  )
    return
  const pad = yield* Scratchpad.resolve({
    lookup: (id) => (id === sessionID ? Effect.succeed(session) : lookup(id)),
    data,
    sessionID,
  })
  if (!pad || !safeDirectory(pad.dir)) return
  const swarm = session.metadata?.[KiloAgentManagerRpc.SWARM_METADATA_KEY]
  const owner = pad.owner ? session : yield* lookup(SessionID.make(pad.id))
  if (!owner || owner.parentID || owner.projectID !== session.projectID) return
  if (swarm && (swarm !== owner.id || session.parentID || session.location.directory === owner.location.directory))
    return
  if (
    owner.metadata?.[KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY] ||
    owner.metadata?.[KiloAgentManagerRpc.SWARM_METADATA_KEY]
  )
    return
  return { dir: pad.dir, owner: owner.id, member: pad.owner || swarm === owner.id }
})

const current = Effect.fn(function* (ctx: Context, group: Group) {
  if (!group.member) return
  const file = yield* ctx.storage.get(key(group.owner))
  // Recheck the canonical path on every use, including after a file or directory was replaced by a link.
  if (typeof file === "string" && PlanFile.savedMarkdown(file, path.dirname(file)) === file) return file
})

const incidental = /(^|[./ _-])(pr\d*|pull[-_ ]request|drafts?|logs?|screenshots?)([./ _-]|$)/i

/** Bounded breadth-first scan of names only. AGENTS.md and skills already have their own context. */
export function index(dir: string, plan?: string) {
  const docs: { ref: string; path: string }[] = []
  if (!safeDirectory(dir)) return docs
  const add = (ref: string, file: string) => {
    docs.push({ ref, path: file })
    if (Buffer.byteLength(JSON.stringify(docs)) > MAX_BYTES) docs.pop()
  }
  if (plan) add(PLAN, plan)
  const pending = [""]
  let remaining = MAX_ENTRIES
  for (const prefix of pending) {
    if (!remaining) break
    const entries = Scratchpad.entries(path.join(dir, prefix), remaining)
    remaining -= entries.length
    for (const entry of entries) {
      const name = prefix + entry.name
      if (entry.name.startsWith(".") || /\p{Cc}/u.test(name) || incidental.test(name)) continue
      if (entry.isDirectory() && name !== "skills" && name.split("/").length <= 2) pending.push(`${name}/`)
      if (!entry.isFile() || name === "AGENTS.md" || !/\.(md|mdx|markdown)$/i.test(name)) continue
      add(NOTES + name, path.join(dir, name))
      if (docs.length === MAX_DOCS) return docs
    }
  }
  return docs
}

const unavailable = () => new Tool.Error({ message: "Shared document unavailable in this Swarm." })

/** Only explicit Swarm references and external Markdown use this route. Ordinary reads retain their own permissions. */
export const resolve = Effect.fn(function* (
  ctx: Context,
  lookup: Lookup,
  data: string,
  sessionID: SessionID,
  name: string,
) {
  const scope = yield* group(ctx, lookup, data, sessionID)
  if (!scope) return yield* unavailable()
  if (name.startsWith(NOTES) || FSUtil.contains(scope.dir, name)) {
    const file = name.startsWith(NOTES) ? path.resolve(scope.dir, name.slice(NOTES.length)) : path.normalize(name)
    if (PlanFile.savedMarkdown(file, scope.dir)) return file
    return yield* unavailable()
  }
  const plan = yield* current(ctx, scope)
  if (plan && (name === PLAN || name === plan)) return plan
  return yield* unavailable()
})

export const install = Effect.fn(function* (ctx: Context, lookup: Lookup, data: string) {
  const scope = (id: SessionID) => group(ctx, lookup, data, id)
  yield* ctx.rpc
    .register(KiloPlanRpc.Definition, {
      shared: ({ sessionID }) =>
        Effect.gen(function* () {
          const shared = yield* scope(sessionID)
          const file = shared && (yield* current(ctx, shared))
          return shared && file ? { owner: shared.owner, path: file } : null
        }),
    })
    .pipe(Effect.orDie)

  yield* ctx.tool
    .transform((editor) =>
      editor.add({
        name: "swarm_documents",
        options: { codemode: false, permission: "read" },
        description:
          "Find the finalized plan (swarm:plan) and shared Markdown when useful. Use read or open_plan with a ref or path. Cite the path in chat or on the board.",
        input: Schema.Struct({}),
        output: Schema.String,
        execute: (_, call) =>
          Effect.gen(function* () {
            const shared = yield* scope(call.sessionID)
            if (!shared) return yield* unavailable()
            yield* ctx.permission.assert({
              action: "read",
              resources: [shared.dir],
              agent: call.agent,
              sessionID: call.sessionID,
              source: { type: "tool", messageID: call.messageID, id: call.id },
            })
            const plan = yield* current(ctx, shared)
            return { output: JSON.stringify(index(shared.dir, plan)) }
          }),
      }),
    )
    .pipe(Effect.orDie)

  yield* ctx.session.hook("experimental.tool.snapshot", (event) =>
    Effect.gen(function* () {
      if (!(yield* scope(event.sessionID))) event.hidden.add("swarm_documents")
    }),
  )

  yield* ctx.tool.hook("execute.before", (event) =>
    Effect.gen(function* () {
      if (event.tool !== "read") return
      const input = event.input
      if (!input || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") return
      if (input.path !== PLAN && !input.path.startsWith(NOTES)) return
      event.input = { ...input, path: yield* resolve(ctx, lookup, data, event.sessionID, input.path) }
    }),
  )
})

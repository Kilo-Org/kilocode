import path from "path"
import fs from "fs/promises"
import { Cause, Effect, Exit, Fiber, Scope } from "effect"
import { SessionID, PartID, type MessageID } from "@/session/schema"
import { MessageV2 } from "@/session/message-v2"
import { Session } from "@/session/session"
import { Agent } from "@/agent/agent"
import { Instance } from "@/kilocode/instance"
import type { SessionStatus } from "@/session/status"
import { Flag } from "@opencode-ai/core/flag/flag"
import { PlanFollowup } from "@/kilocode/plan-followup"
import { PlanFile } from "@/kilocode/plan-file"
import { KiloSession } from "@/kilocode/session"
import type { SessionDrain } from "@/kilocode/session/drain"
import type { EventV2 } from "@opencode-ai/core/event"
import { Interrupted } from "@opencode-ai/schema/kilocode/session-drain"
import { KiloSessionMessageOrder } from "@/kilocode/session/message-order"
import { KiloSessionPromptQueue } from "@/kilocode/session/prompt-queue"
import { KiloSessionTurn } from "@/kilocode/session/turn"
import { Permission } from "@/permission"
import { refusal } from "@/kilocode/permission/managed"
import { PermissionProvenance } from "@/kilocode/permission/provenance"
import { Question } from "@/question"
import { InstanceRef } from "@/effect/instance-ref"
import { environmentDetails } from "@/kilocode/editor-context"
import { Identifier } from "@/id/id"
import { Filesystem } from "@/util/filesystem"
import NATIVE_PLAN_PROMPT from "@/kilocode/session/native-plan-prompt.txt"
import { KiloMemory } from "@kilocode/kilo-memory/effect"
import { MemoryPaths } from "@kilocode/kilo-memory/effect/paths"
import { MemoryMarker } from "@/kilocode/memory/marker"
import { KilocodeSystemPrompt } from "@/kilocode/system-prompt"
import { KiloToolRegistry } from "@/kilocode/tool/registry"
import { consumeAutoTitle, markAutoTitle } from "@/kilo-sessions/rename-adoptions"
import type { TelemetryScope } from "@kilocode/kilo-telemetry"

export namespace KiloSessionPrompt {
  const modes = ["ask", "plan", "architect"]
  type Intake = { cancelled: boolean; fiber?: Fiber.Fiber<unknown, unknown> }
  const intakes = new Map<SessionID, Set<Intake>>()

  export function intake<A, E, R>(sessionID: SessionID, work: Effect.Effect<A, E, R>) {
    return Effect.scoped(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const scope = yield* Scope.Scope
          const entry: Intake = { cancelled: false }
          const cleanup = Effect.sync(() => {
            const entries = intakes.get(sessionID)
            entries?.delete(entry)
            if (entries?.size === 0) intakes.delete(sessionID)
          })
          const entries = intakes.get(sessionID) ?? new Set()
          entries.add(entry)
          intakes.set(sessionID, entries)
          const fiber = yield* work.pipe(Effect.ensuring(cleanup), Effect.forkIn(scope, { startImmediately: true }))
          entry.fiber = fiber
          if (entry.cancelled) yield* Fiber.interrupt(fiber)
          return yield* restore(Fiber.join(fiber))
        }),
      ),
    )
  }

  export const abortIntakes = Effect.fn("KiloSessionPrompt.abortIntakes")(function* (sessionID: SessionID) {
    const entries = [...(intakes.get(sessionID) ?? [])]
    yield* Effect.forEach(
      entries,
      (entry) => {
        entry.cancelled = true
        return entry.fiber ? Fiber.interrupt(entry.fiber) : Effect.void
      },
      { concurrency: "unbounded", discard: true },
    )
  })

  export function titleID(sessionID: SessionID) {
    return `title-${sessionID}`
  }

  /**
   * Auto-title write gate for ensureTitle: re-check default title and mark
   * before setTitle. Returns true when the caller should call setTitle (mark
   * already recorded). On setTitle failure call `clearAutoTitleMark`.
   * K1: mark BEFORE write; consume on fail.
   */
  export function prepareAutoTitle(input: {
    sessionID: string
    title: string
    fresh: { title: string } | null | undefined
    isDefaultTitle: (title: string) => boolean
  }): boolean {
    if (!input.fresh || !input.isDefaultTitle(input.fresh.title)) return false
    markAutoTitle(input.sessionID, input.title)
    return true
  }

  /** Clear auto-title mark after a failed setTitle (pair with prepareAutoTitle). */
  export function clearAutoTitleMark(sessionID: string, title: string) {
    consumeAutoTitle(sessionID, title)
  }

  function mode(name: string) {
    return name.toLowerCase()
  }

  function planning(input: { name: string; options?: Record<string, unknown> }) {
    const id = typeof input.options?.id === "string" ? mode(input.options.id) : undefined
    const name = mode(input.name)
    return id === "architect" || name === "plan" || name === "architect"
  }

  function supportsPlanFollowup() {
    return ["cli", "vscode", "jetbrains"].includes(Flag.KILO_CLIENT)
  }

  /**
   * Determines whether the plan follow-up prompt should be shown.
   * Checks if the plan_exit tool was called in the last assistant turn.
   * Exported so tests can verify the logic independently.
   */
  export function shouldAskPlanFollowup(input: { messages: MessageV2.WithParts[]; abort: AbortSignal }) {
    if (input.abort.aborted) return false
    if (!supportsPlanFollowup()) return false
    const idx = input.messages.findLastIndex((m) => m.info.role === "user")
    return input.messages
      .slice(idx + 1)
      .some((msg) =>
        msg.parts.some((p) => p.type === "tool" && p.tool === "plan_exit" && p.state.status === "completed"),
      )
  }

  /**
   * Checks for plan follow-up and asks the user if needed.
   * Returns "continue" if the loop should continue, "break" otherwise.
   */
  export async function askPlanFollowup(input: {
    sessionID: SessionID
    messages: MessageV2.WithParts[]
    abort: AbortSignal
    question: Pick<Question.Interface, "ask" | "list" | "reject">
    permit?: TelemetryScope | null
  }): Promise<"continue" | "break"> {
    if (!shouldAskPlanFollowup({ messages: input.messages, abort: input.abort })) return "break"
    const ctx = Instance.current
    const run = <A, E>(effect: Effect.Effect<A, E>) =>
      Effect.runPromise(effect.pipe(Effect.provideService(InstanceRef, ctx)))
    const ask = Instance.bind(PlanFollowup.ask)
    const action = await ask({
      sessionID: input.sessionID,
      messages: input.messages,
      abort: input.abort,
      permit: input.permit,
      // Keep the listener-local service for replies and the instance ref for directory-routed events.
      question: {
        ask: Instance.bind((request: Parameters<Question.Interface["ask"]>[0]) => run(input.question.ask(request))),
        list: Instance.bind(() => run(input.question.list())),
        reject: Instance.bind((requestID: Parameters<Question.Interface["reject"]>[0]) =>
          run(input.question.reject(requestID)),
        ),
      },
    })
    return action === "continue" ? "continue" : "break"
  }

  export const cancelTree = Effect.fn("KiloSessionPrompt.cancelTree")(
    function* (input: {
      sessionID: SessionID
      sessions: Pick<Session.Interface, "children">
      drain: Pick<SessionDrain.Interface, "track">
      events: Pick<EventV2.Interface, "publish">
      cancel: (sessionID: SessionID, opts?: { background?: boolean }) => Effect.Effect<void>
      stop: (sessionID: SessionID, work: Effect.Effect<void>) => Effect.Effect<void>
      scope?: "session" | "tree"
    }) {
      function descendants(sessionID: SessionID): Effect.Effect<SessionID[]> {
        return Effect.gen(function* () {
          const children = yield* input.sessions.children(sessionID)
          const nested = yield* Effect.forEach(children, (child) => descendants(child.id), { concurrency: "unbounded" })
          return [...children.map((child) => child.id), ...nested.flat()]
        })
      }

      const cancel = (sessionID: SessionID) =>
        Effect.gen(function* () {
          yield* KiloSessionPromptQueue.cancel(sessionID)
          PlanFollowup.abort(sessionID)
          yield* abortIntakes(sessionID)
          yield* input.cancel(sessionID, { background: input.scope !== "session" })
        })

      yield* input.stop(
        input.sessionID,
        Effect.gen(function* () {
          const children = input.scope === "session" ? [] : yield* descendants(input.sessionID)
          yield* Effect.forEach(
            [input.sessionID, ...children],
            (id) => (id === input.sessionID ? cancel(id) : input.stop(id, cancel(id))),
            { concurrency: "unbounded", discard: true },
          )
        }),
      )
    },
    (work, input) =>
      input.drain.track(
        input.sessionID,
        work.pipe(Effect.ensuring(input.events.publish(Interrupted, { sessionID: input.sessionID }))),
      ),
  )

  export const recoverDanglingAssistant = Effect.fn("KiloSessionPrompt.recoverDanglingAssistant")(function* (input: {
    sessionID: SessionID
    status: Pick<SessionStatus.Interface, "get">
    sessions: Pick<Session.Interface, "messages" | "removeMessage">
  }) {
    const state = yield* input.status.get(input.sessionID)
    if (state.type !== "idle") return

    const msgs = yield* input.sessions.messages({ sessionID: input.sessionID, limit: 2 })
    const tail = msgs.at(-1)
    if (!tail || tail.info.role !== "assistant") return
    if (tail.parts.length > 0 || tail.info.finish || tail.info.error) return

    const prev = msgs.at(-2)
    if (!prev || prev.info.role !== "user") return
    if (tail.info.parentID !== prev.info.id) return

    // Status is per process: another Kilo process on the same data directory can still be waiting on this reply.
    if (yield* KiloSessionTurn.foreign(input.sessionID)) return

    yield* input.sessions.removeMessage({ sessionID: input.sessionID, messageID: tail.info.id })
  })

  export const recoverProviderFinishError = Effect.fn("KiloSessionPrompt.recoverProviderFinishError")(
    function* (input: {
      sessionID: SessionID
      status: Pick<SessionStatus.Interface, "get">
      sessions: Pick<Session.Interface, "messages" | "removeMessage">
    }) {
      const state = yield* input.status.get(input.sessionID)
      if (state.type !== "idle") return

      const msgs = yield* input.sessions.messages({ sessionID: input.sessionID, limit: 2 })
      const tail = msgs.at(-1)
      if (!tail || tail.info.role !== "assistant") return
      if (tail.info.finish !== "error" || tail.info.error) return
      if (!tail.parts.some((part) => part.type === "step-finish" && part.reason === "error")) return

      const prev = msgs.at(-2)
      if (!prev || prev.info.role !== "user") return
      if (tail.info.parentID !== prev.info.id) return

      // Status is per process: another Kilo process on the same data directory can still be waiting on this reply.
      if (yield* KiloSessionTurn.foreign(input.sessionID)) return

      yield* input.sessions.removeMessage({ sessionID: input.sessionID, messageID: tail.info.id })
    },
  )

  /**
   * Removes a failed assistant tail that produced nothing the user can see, so the next prompt does not
   * append after an "An error occurred" shell. The error itself has already been surfaced to clients via
   * `session.error` and the outcome card.
   *
   * Distinct from [recoverProviderFinishError], which handles a `finish === "error"` tail carrying no
   * `info.error`. This one is the inverse: `info.error` is set.
   *
   * The parts guard is an allowlist of turn scaffolding on purpose. A turn that emitted text or
   * reasoning, or ran a tool, keeps its message: that record is what explains file changes which are
   * still applied on disk. Any part type not listed here blocks removal, so a new part type fails safe.
   */
  export const recoverFailedAssistant = Effect.fn("KiloSessionPrompt.recoverFailedAssistant")(function* (input: {
    sessionID: SessionID
    status: Pick<SessionStatus.Interface, "get">
    sessions: Pick<Session.Interface, "messages" | "removeMessage">
  }) {
    const state = yield* input.status.get(input.sessionID)
    if (state.type !== "idle") return

    const msgs = yield* input.sessions.messages({ sessionID: input.sessionID, limit: 2 })
    const tail = msgs.at(-1)
    if (!tail || tail.info.role !== "assistant") return
    if (!tail.info.error) return
    // A user Stop is not a failure. Its record is what clients read back to show "Stopped", so it stays.
    if (MessageV2.AbortedError.isInstance(tail.info.error)) return
    if (!tail.parts.every((part) => part.type === "step-start" || part.type === "step-finish")) return

    const prev = msgs.at(-2)
    if (!prev || prev.info.role !== "user") return
    if (tail.info.parentID !== prev.info.id) return

    // Status is per process: another Kilo process on the same data directory can still be waiting on this reply.
    if (yield* KiloSessionTurn.foreign(input.sessionID)) return

    yield* input.sessions.removeMessage({ sessionID: input.sessionID, messageID: tail.info.id })
  })

  export function guardPermissions(input: {
    agent: { name: string; permission: Permission.Ruleset }
    session: Pick<Session.Info, "permission">
  }) {
    const rules = input.session.permission ?? []
    if (!modes.includes(mode(input.agent.name))) return rules
    return Permission.merge(
      rules,
      input.agent.permission,
      rules.filter((rule) => rule.action === "deny"),
    )
  }

  export function hardPermissions(input: { agent: { name: string; permission: Permission.Ruleset } }) {
    if (!modes.includes(mode(input.agent.name))) return
    return input.agent.permission
  }

  export function mergeToolPermissions(input: { existing: Permission.Ruleset; toggles: Permission.Ruleset }) {
    const names = new Set(input.toggles.map((rule) => rule.permission))
    return [...input.existing.filter((rule) => !names.has(rule.permission)), ...input.toggles]
  }

  /**
   * Collapse duplicate rules keeping the last occurrence of each distinct one.
   *
   * `guardPermissions` re-appends agent rules for ask/plan/architect modes and the plan
   * agent definition itself merges its edit guard several times, so the assembled ruleset
   * can carry the same rule block multiple times. Evaluation (`findLast`) and provenance
   * (the tagged last copy wins) are unchanged by collapsing, but denial messages and
   * pending-permission payloads stop showing stacked copies of the same block.
   */
  export function dedupeRuleset(rules: Permission.Ruleset): Permission.Ruleset {
    const seen = new Set<string>()
    const kept: Permission.Rule[] = []
    for (let i = rules.length - 1; i >= 0; i--) {
      const rule = rules[i] as PermissionProvenance.SourcedRule
      const key = `${rule.permission}\u0000${rule.pattern}\u0000${rule.action}\u0000${rule.source ?? ""}`
      if (seen.has(key)) continue
      seen.add(key)
      kept.push(rule)
    }
    return kept.reverse()
  }

  /** Assemble the ruleset and hard ruleset for a permission ask, deduped. */
  export function buildAskRuleset(input: {
    agent: Pick<Agent.Info, "name" | "permission">
    session: Pick<Session.Info, "permission">
    origins?: PermissionProvenance.Origins
  }): { ruleset: Permission.Ruleset; hardRuleset?: Permission.Ruleset } {
    // Tag every rule with its true origin before merging, so the winning rule (chosen by
    // findLast) reports the correct source instead of classify() having to guess.
    // guardPermissions re-appends agent.permission for ask/plan/architect modes and prepends
    // session.permission, so tag those inputs up front rather than the outer copy alone.
    const taggedAgent = PermissionProvenance.tagAgent(input.agent.permission, input.origins)
    const taggedSession = PermissionProvenance.tagSession(input.session.permission ?? [])
    const ruleset = dedupeRuleset(
      Permission.merge(
        taggedAgent,
        guardPermissions({
          agent: { name: input.agent.name, permission: taggedAgent },
          session: { permission: taggedSession },
        }),
      ),
    )
    const hardRuleset = hardPermissions({ agent: { name: input.agent.name, permission: input.agent.permission } })
    return { ruleset, hardRuleset: hardRuleset ? dedupeRuleset(hardRuleset) : undefined }
  }

  export const askPermission = Effect.fn("KiloSessionPrompt.askPermission")(function* (input: {
    permission: Pick<Permission.Interface, "ask">
    agents: Pick<Agent.Interface, "get">
    sessions: Pick<Session.Interface, "get">
    origins?: PermissionProvenance.Origins
    currentOrigins?: Effect.Effect<PermissionProvenance.Origins>
    agent: Agent.Info
    session: Session.Info
    request: Omit<Permission.AskInput, "ruleset" | "hardRuleset" | "reload">
    authorized?: (outcome: Permission.AskOutcome) => void
  }) {
    const agent = (yield* input.agents.get(input.agent.name)) ?? input.agent
    const session = yield* input.sessions
      .get(input.session.id)
      .pipe(Effect.catchCause(() => Effect.succeed(input.session)))

    const origins = input.currentOrigins ? yield* input.currentOrigins : input.origins
    const { ruleset, hardRuleset } = buildAskRuleset({
      agent,
      session,
      origins,
    })
    const reload = () =>
      Effect.gen(function* () {
        const agent = (yield* input.agents.get(input.agent.name)) ?? input.agent
        const session = yield* input.sessions.get(input.session.id).pipe(Effect.mapError(() => refusal("changed")))
        const origins = input.currentOrigins ? yield* input.currentOrigins : input.origins
        return buildAskRuleset({ agent, session, origins })
      })
    const outcome = yield* input.permission.ask({ ...input.request, agent: agent.name, ruleset, hardRuleset, reload })
    input.authorized?.(outcome)

    if (outcome.manual) return { source: "manual" } satisfies PermissionProvenance.Approval
    return PermissionProvenance.classify({ rule: outcome.rule, agent: agent.name, origins })
  })

  /** Mutable per-turn cache for deterministic environment detail blocks. */
  export interface EnvCache {
    blocks?: Map<string, string>
  }

  export function memoryToolEnabled(input: { ctx: MemoryPaths.Ctx }) {
    return KiloToolRegistry.memoryToolsEnabled({ ctx: input.ctx })
  }

  export function memoryCache(): MemoryMarker.Cache {
    return {}
  }

  // Pin the injected memory block per session. Reading the live index every step/turn
  // (each session digest rewrites it) busts the provider prompt cache for instructions +
  // the whole history. Build once at session start and reuse the same block verbatim,
  // which also excludes this session's own digest from its index.
  type PinnedMemory = { blocks: string[]; enabled: boolean; marker?: MemoryMarker.Info }
  const PINNED_MEMORY_MAX = 512
  const pinnedMemory = new Map<string, PinnedMemory>()

  function writePinnedMemory(sessionID: string, value: PinnedMemory) {
    pinnedMemory.set(sessionID, value)
    if (pinnedMemory.size > PINNED_MEMORY_MAX) {
      const oldest = pinnedMemory.keys().next().value
      if (oldest !== undefined) pinnedMemory.delete(oldest)
    }
  }

  /** Test-only: drop the per-session pinned memory block cache. */
  export function clearPinnedMemory() {
    pinnedMemory.clear()
  }

  // Returns the injected memory blocks only; the caller keeps upstream's env line untouched and appends
  // these. Pinned per session (built once at the first step, reused byte-identically after).
  export const memoryInject = Effect.fn("KiloSessionPrompt.memoryInject")(function* (input: {
    ctx: MemoryPaths.Ctx
    sessionID: SessionID
    record: boolean
    cache: MemoryMarker.Cache
  }) {
    const enabled = yield* memoryToolEnabled({ ctx: input.ctx })
    const verbose =
      input.cache.verbose ??
      (enabled
        ? yield* Effect.tryPromise(() => KiloMemory.status({ ctx: input.ctx })).pipe(
            Effect.map((item) => item.state.verbose),
            // Fail closed: unavailable state must not persist memory snippets.
            Effect.catch(() => Effect.succeed(false)),
          )
        : false)
    const cached = pinnedMemory.get(input.sessionID)
    const built =
      cached?.enabled === enabled
        ? cached
        : yield* KilocodeSystemPrompt.memoryBlocks({
            ctx: input.ctx,
            sessionID: input.sessionID,
            record: input.record,
            enabled,
          }).pipe(
            Effect.map((mem) => ({ blocks: mem.blocks, enabled, marker: mem.marker })),
            Effect.tap((mem) => Effect.sync(() => writePinnedMemory(input.sessionID, mem))),
          )
    MemoryMarker.startup({ marker: built.marker, cache: input.cache, verbose })
    return built.blocks
  })

  export function memoryPart(input: { sessionID: SessionID; message: MessageV2.Assistant; cache: MemoryMarker.Cache }) {
    return MemoryMarker.part(input)
  }

  /** Internal turns retain the last real input's prefix without changing historical editor blocks. */
  export function inheritContext(user: MessageV2.User, context: MessageV2.User | undefined) {
    const editorContext = staticContext(user.editorContext ?? context?.editorContext)
    const system = user.system ?? context?.system
    if (editorContext === user.editorContext && system === user.system) return user
    return { ...user, editorContext, system }
  }

  /** Persist only system-environment facts, never an old editor file or tab snapshot. */
  export function staticContext(editor: MessageV2.EditorContext | undefined): MessageV2.EditorContext | undefined {
    if (!editor) return undefined
    if (Object.keys(editor).every((key) => key === "shell")) return editor
    return { shell: editor.shell }
  }

  /**
   * Reconstructs dynamic editor context on every user message without
   * persisting synthetic prompt scaffolding. Using each message's creation
   * time keeps historical blocks byte-identical, so later turns only append
   * instead of moving the block and discarding the provider prompt cache.
   */
  export function injectEditorContext(input: {
    msgs: MessageV2.WithParts[]
    session: Pick<Session.Info, "directory" | "path">
    sessionID: SessionID
    cache: EnvCache
  }) {
    const route = {
      directory: input.session.directory,
      worktree: path.resolve(
        input.session.directory,
        ...(input.session.path
          ?.split("/")
          .filter(Boolean)
          .map(() => "..") ?? []),
      ),
    }
    input.cache.blocks ??= new Map()
    for (const msg of input.msgs) {
      if (msg.info.role !== "user") continue
      if (
        msg.parts.some(
          (part) => part.type === "text" && part.synthetic && part.text.trimStart().startsWith("<environment_details>"),
        )
      )
        continue
      const block =
        input.cache.blocks.get(msg.info.id) ??
        environmentDetails(
          {
            ...route,
            ...msg.info.editorContext,
          },
          new Date(msg.info.time.created),
        )
      input.cache.blocks.set(msg.info.id, block)
      msg.parts.push({
        id: PartID.make(Identifier.ascending("part")),
        sessionID: input.sessionID,
        messageID: msg.info.id,
        type: "text",
        text: block,
        synthetic: true,
      } satisfies MessageV2.TextPart)
    }
  }

  /**
   * Ensures the plan file directory exists. Pre-checks with `Filesystem.isDir`
   * because `fs.mkdir(recursive: true)` still throws `EEXIST` on Windows
   * OneDrive ReparsePoint directories in some Node versions (kilocode#9755).
   */
  export async function ensurePlanDir(dir: string) {
    if (await Filesystem.isDir(dir)) return
    await fs.mkdir(dir, { recursive: true })
  }

  /**
   * Injects plan-specific reminders into the user message when using the plan agent.
   * Ensures the plan file directory exists and tells the agent where to write.
   */
  export async function insertPlanReminders(input: {
    agent: { name: string; options?: Record<string, unknown> }
    session: Session.Info
    userMessage: MessageV2.WithParts
    messages?: MessageV2.WithParts[]
  }) {
    if (!planning(input.agent)) return
    const add = (text: string) =>
      input.userMessage.parts.push({
        id: PartID.ascending(),
        messageID: input.userMessage.info.id,
        sessionID: input.userMessage.info.sessionID,
        type: "text",
        text,
        synthetic: true,
      })

    // keep bind(): inside Effect.promise the project context is lost, so Instance.current throws without it
    const ctx = Instance.bind(() => Instance.current)()
    const plan = Session.plan(input.session, ctx)

    if (mode(input.agent.name) === "plan") add(`\n\n${NATIVE_PLAN_PROMPT}`)

    const file = input.messages ? PlanFile.latest(input.messages) : undefined
    const saved = PlanFile.resolve(file, ctx)
    const target = saved ?? plan
    const time = input.session.time.created
    const dir = path.dirname(target)
    if (!saved || !(await Filesystem.exists(target))) await ensurePlanDir(dir)

    const info = saved
      ? `The current saved plan file is ${target}. Read and edit this file when refining the plan.`
      : `Use any exact plan file path from user or project instructions unchanged. If only a directory is specified, create the plan there; otherwise create it in ${dir}. For generated filenames, use ${time}-<concise-kebab-case-suffix>.md, choosing the suffix from the plan details, for example ${time}-database-cache-plan.md.`
    const body = [
      "## Plan File",
      info,
      "Use the chosen plan path as the main plan file. Do not write or edit other files unless the user explicitly asks and your permissions allow it.",
      "Project/user instructions about plan location (for example plans/ or .plans/) are authorized when permissions allow them; they do not conflict with this reminder. When finalizing, call plan_exit with the path of the plan file you wrote.",
      "In the visible final response, cite the saved plan path as an inline code span so the client can open it as a document. Cite other user-facing files you create the same way instead of pasting the full file into chat.",
      ...(Flag.KILO_CLIENT === "vscode"
        ? ["When the plan is ready for user review, call open_plan with the saved path before calling plan_exit."]
        : []),
      supportsPlanFollowup()
        ? "When the plan is implementation-ready, write the main plan file and call plan_exit. Do not ask the user to choose between finalizing and refining in chat; the client follow-up after plan_exit asks whether to implement the saved plan or keep refining."
        : 'Before creating or updating the plan file, or calling plan_exit, ask the user to choose exactly one of: "Finalize and save the plan" or "Continue refining". If the user chooses to finalize, write the main plan file, then call plan_exit.',
    ].join("\n")
    add(`\n\n<system-reminder>\n${body}\n</system-reminder>`)
  }

  /**
   * Determines the close reason for a session turn.
   * Checks for an explicit reason first (e.g. set on error during runLoop),
   * then falls back to inspecting the Effect exit value.
   */
  export function resolveCloseReason(input: {
    sessionID: string
    closeReasons: Map<string, KiloSession.CloseReason>
    exit: Exit.Exit<any, any>
  }): KiloSession.CloseReason {
    const explicit = input.closeReasons.get(input.sessionID)
    input.closeReasons.delete(input.sessionID)
    if (explicit) return explicit
    if (Exit.isFailure(input.exit)) {
      return Cause.hasInterruptsOnly(input.exit.cause) ? "interrupted" : "error"
    }
    return "completed"
  }

  /**
   * Maximum number of compactions attempted within a single turn before we
   * surface an exhaustion error. Three is enough to cover a normal overflow
   * compaction plus a summary-self-overflow retry without spinning forever.
   */
  export const MAX_COMPACTION_ATTEMPTS = 3

  /**
   * Guards a compaction attempt. When the attempt count has already reached
   * `MAX_COMPACTION_ATTEMPTS`, marks the close reason as `"error"`, attaches a
   * `ContextOverflowError` to the assistant message (if provided), and returns
   * `{ exhausted: true }` so callers can break out of the loop. Otherwise
   * returns `{ exhausted: false }`.
   */
  export function guardCompactionAttempt(input: {
    sessionID: string
    attempts: number
    closeReasons: Map<string, KiloSession.CloseReason>
    message?: MessageV2.Assistant
  }) {
    if (input.attempts < MAX_COMPACTION_ATTEMPTS) return { exhausted: false as const }
    const error = new MessageV2.ContextOverflowError({
      message: `Compaction exhausted: context still exceeds model limits after ${MAX_COMPACTION_ATTEMPTS} attempts. Start a new session to continue.`,
    }).toObject()
    input.closeReasons.set(input.sessionID, "error")
    if (input.message) {
      // Preserve any pre-existing error/finish the caller already set; only fill in blanks.
      input.message.error ??= error
      input.message.finish ??= "error"
    }
    return { exhausted: true as const, error }
  }

  /**
   * Marks summaries of an interrupted compaction as aborted. An unfinished summary
   * keeps the compaction task pending, so the next prompt would run it again.
   */
  export function settleCompaction(input: {
    sessions: Pick<Session.Interface, "messages" | "updateMessage">
    sessionID: SessionID
    parentID: MessageID
  }) {
    return Effect.gen(function* () {
      const msgs = yield* input.sessions.messages({ sessionID: input.sessionID })
      for (const msg of msgs) {
        const info = msg.info
        if (info.role !== "assistant" || info.summary !== true || info.parentID !== input.parentID) continue
        if (info.finish) continue
        info.error ??= MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
          providerID: info.providerID,
          aborted: true,
        })
        info.finish = "error"
        info.time.completed ??= Date.now()
        yield* input.sessions.updateMessage(info)
      }
    }).pipe(Effect.ignore)
  }

  /**
   * Returns true when `msgs` contains at least one completed, error-free summary
   * assistant.
   */
  export function hasCompletedSummary(msgs: MessageV2.WithParts[]): boolean {
    return msgs.some((m) => m.info.role === "assistant" && m.info.summary === true && !!m.info.finish && !m.info.error)
  }

  /**
   * Returns a possibly-trimmed copy of `msgs` where everything earlier than the
   * newest completed summary's parent user message is dropped. Idempotent — a
   * second call on the already-trimmed list is a no-op.
   *
   * Complements the shared `MessageV2.filterCompacted`, which only breaks when
   * the summary's parent has a `compaction` part. Manual `/compact` and auto-
   * compactions dispatched against a plain text user produce summaries whose
   * parent is a text user; `filterCompacted` keeps the full pre-summary history
   * in that case, which is how the reference session ended up re-shipping
   * multi-MB base-64 images on every turn.
   *
   * If no completed summary is found, or the summary's parent is absent from
   * `msgs`, `msgs` is returned unchanged.
   */
  export function trimBeforeLastSummary(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    const summary = msgs.reduce<{ msg: MessageV2.WithParts; index: number } | undefined>((latest, msg, index) => {
      const info = msg.info
      if (info.role !== "assistant" || info.summary !== true || !info.finish || info.error) return latest
      if (!latest || KiloSessionMessageOrder.compare(msg, latest.msg, index, latest.index) > 0) return { msg, index }
      return latest
    }, undefined)
    if (!summary) return msgs
    const info = summary.msg.info
    if (info.role !== "assistant") return msgs
    const parentIdx = msgs.findIndex((m) => m.info.id === info.parentID)
    if (parentIdx === -1) return msgs
    return parentIdx === 0 ? msgs : msgs.slice(parentIdx)
  }

  /**
   * Returns a shallow-modified copy of `msgs` where every message before the
   * last real user turn has its media stripped:
   *   - `file` parts with an image/PDF MIME become placeholder `text` parts
   *     (same placeholder shape as `toModelMessagesEffect({ stripMedia: true })`).
   *   - Completed assistant `tool` parts keep their non-media attachments but
   *     drop image/PDF attachments.
   *
   * The cutoff anchors on the newest user message that carries at least one
   * non-synthetic part. Synthetic-only user turns — e.g. the `"Summarize the
   * task tool output above…"` message emitted by `handleSubtask` when a task
   * command continues a turn, or the auto-compaction continue prompt in
   * `compaction.process` — do not count as the current turn, so attachments
   * the user just sent before that handoff are preserved.
   *
   * Media in and after the cutoff is left alone so the model can still
   * analyse attachments the user just sent. Shallow copies only — input is
   * never mutated.
   */
  export function stripHistoricalMedia(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    const cutoff = msgs.findLastIndex(
      (m) => m.info.role === "user" && m.parts.some((p) => p.type !== "text" || !p.synthetic),
    )
    if (cutoff <= 0) return msgs
    return msgs.map((msg, idx) => {
      if (idx >= cutoff) return msg
      const parts = msg.parts.map((part) => {
        if (part.type === "file" && MessageV2.isMedia(part.mime)) {
          return {
            id: part.id,
            sessionID: part.sessionID,
            messageID: part.messageID,
            type: "text" as const,
            text: `[Attached ${part.mime}: ${part.filename ?? "file"}]`,
          } satisfies MessageV2.TextPart
        }
        if (part.type === "tool" && part.state.status === "completed" && part.state.attachments?.length) {
          const kept = part.state.attachments.filter((a) => !MessageV2.isMedia(a.mime))
          if (kept.length === part.state.attachments.length) return part
          return { ...part, state: { ...part.state, attachments: kept } }
        }
        return part
      })
      return { ...msg, parts }
    })
  }

  /**
   * Convenience wrapper: calls `stripHistoricalMedia` only when `msgs` contains
   * a completed summary. Keeps the main-prompt call site to a single line.
   */
  export function maybeStripHistoricalMedia(msgs: MessageV2.WithParts[]): MessageV2.WithParts[] {
    return hasCompletedSummary(msgs) ? stripHistoricalMedia(msgs) : msgs
  }
}

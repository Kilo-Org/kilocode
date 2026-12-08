import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import path from "path"
import fs from "node:fs" // kilocode_change
import { SessionV1 } from "@opencode-ai/core/v1/session"
import os from "os"
import { KiloSessionPrompt } from "@/kilocode/session/prompt" // kilocode_change
import { KiloAttachment } from "@/kilocode/session/attachment" // kilocode_change
import { unavailable } from "@/kilocode/provider/catalog-recovery" // kilocode_change
import { BoardContext } from "@/kilocode/board/context" // kilocode_change
import { SKILL_SHELL_DISABLED, SKILL_SHELL_UNTRUSTED } from "@/kilocode/skills/display" // kilocode_change
import { KiloSessionMessageOrder } from "@/kilocode/session/message-order" // kilocode_change
import { KiloSessionPromptQueue } from "@/kilocode/session/prompt-queue" // kilocode_change
import { KiloSession } from "@/kilocode/session" // kilocode_change
import { KiloSessionTitle } from "@/kilocode/session/title" // kilocode_change
import { SessionTranscript } from "@/kilocode/session/transcript" // kilocode_change
import { KiloCostPropagation } from "@/kilocode/session/cost-propagation" // kilocode_change
import { KiloSessionProcessor } from "@/kilocode/session/processor" // kilocode_change
import * as KiloWorkflowVariant from "@/kilocode/session/workflow-variant" // kilocode_change
import { KiloSessionOverflow } from "@/kilocode/session/overflow" // kilocode_change
import * as ClaudeBackend from "@/claude/backend" // kilocode_change - Claude Agent SDK backend
import { KiloReference } from "@/kilocode/reference/contains" // kilocode_change
import { KiloReadObject } from "@/kilocode/tool/read-object" // kilocode_change
import { isInterrupted } from "@/kilocode/effect/cause" // kilocode_change
import * as SandboxPolicy from "@/kilocode/sandbox/policy" // kilocode_change
import { CommandTimeout } from "@/kilocode/command-timeout" // kilocode_change
import { model as modelEnv } from "@/kilocode/process/env" // kilocode_change
import { Suggestion } from "@/kilocode/suggestion" // kilocode_change
import { Question } from "@/question" // kilocode_change
import { BUILTIN_COMMANDS } from "@/kilocode/session/builtin-commands" // kilocode_change
import { zod } from "@opencode-ai/core/effect-zod" // kilocode_change
import { withStatics } from "@opencode-ai/core/schema" // kilocode_change
import { SessionID, MessageID, PartID } from "./schema"
import type { NotFoundError } from "@/storage/storage"
import { MessageV2 } from "./message-v2"
import { SessionRevert } from "./revert"
import { Session } from "./session"
import { Agent } from "../agent/agent"
import { Provider } from "@/provider/provider"

import { type Tool as AITool, tool, jsonSchema } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { SessionCompaction } from "./compaction"
import { SystemPrompt } from "./system"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import { MAX_STEPS_PROMPT } from "@opencode-ai/core/session/runner/max-steps"
import { ToolRegistry } from "@/tool/registry"
import { MCP } from "../mcp"
import { LSP } from "@/lsp/lsp"
import { ulid } from "ulid"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Stream from "effect/Stream"
import { Command } from "../command"
import { pathToFileURL, fileURLToPath } from "url"
import { Config } from "@/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { NamedError } from "@opencode-ai/core/util/error"
import { SessionProcessor } from "./processor"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { LLM } from "./llm"
import { Shell } from "@opencode-ai/core/shell"
import { ShellID } from "@/tool/shell/id"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Truncate } from "@/tool/truncate"
import { Image } from "@/image/image"
import { decodeDataUrl } from "@/util/data-url"
import { Cause, Effect, Exit, Latch, Layer, Option, Scope, Context, Schema, Types } from "effect"
import * as DateTime from "effect/DateTime" // kilocode_change
import { SessionEvent } from "@opencode-ai/core/session/event" // kilocode_change
import { SessionMessage } from "@opencode-ai/core/session/message" // kilocode_change
import { InstanceState } from "@/effect/instance-state"
import { InstanceRef } from "@/effect/instance-ref"
import { Instance } from "@/kilocode/instance"
import { EffectBridge } from "@/effect/bridge"
import { TaskTool, type TaskPromptOps } from "@/tool/task"
import { assertExternalDirectoryEffect } from "@/tool/external-directory" // kilocode_change
import { SessionRunState } from "./run-state"
import { SessionDrain } from "@/kilocode/session/drain" // kilocode_change
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import * as KiloConfiguredReference from "@/kilocode/reference" // kilocode_change
import { eq } from "drizzle-orm"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionReminders } from "./reminders"
import { SessionTools } from "./tools"
import { LLMEvent } from "@opencode-ai/llm"
import { RepositoryCache } from "@opencode-ai/core/repository-cache" // kilocode_change
import { SessionResume } from "@/kilocode/session-resume" // kilocode_change
import { SessionResumeImport } from "@/kilocode/session-resume/import" // kilocode_change
import { KiloSessionContinuation } from "@/kilocode/session/continuation" // kilocode_change
import { KiloSessionControl } from "@/kilocode/session/control" // kilocode_change
import type { AccountContextError } from "@/kilocode/permission/account-context-wire" // kilocode_change
import { Current } from "@/kilocode/permission/managed-context" // kilocode_change
import * as OptionalTelemetry from "@/kilocode/telemetry" // kilocode_change
import { KiloSessionSteering } from "@/kilocode/session/steering" // kilocode_change
import { Goal } from "@/kilocode/session/goal/runner" // kilocode_change
import { GoalPolicy } from "@/kilocode/session/goal/policy" // kilocode_change
import { GoalState } from "@/kilocode/session/goal/state" // kilocode_change

// @ts-ignore
globalThis.AI_SDK_LOG_WARNINGS = false

const decodeMessageInfo = Schema.decodeUnknownExit(SessionV1.Info)
const decodeMessagePart = Schema.decodeUnknownExit(SessionV1.Part)
const MAX_MCP_RESOURCE_BLOB_BYTES = 10 * 1024 * 1024
const SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

const STRUCTURED_OUTPUT_DESCRIPTION = `Use this tool to return your final response in the requested structured format.

IMPORTANT:
- You MUST call this tool exactly once at the end of your response
- The input must be valid JSON matching the required schema
- Complete all necessary research and tool calls BEFORE calling this tool
- This tool provides your final answer - no further actions are taken after calling it`

const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `IMPORTANT: The user has requested structured output. You MUST use the StructuredOutput tool to provide your final response. Do NOT respond with plain text - you MUST call the StructuredOutput tool with your answer formatted according to the schema.`

export const shouldAskPlanFollowup = KiloSessionPrompt.shouldAskPlanFollowup // kilocode_change - retain Kilo plan handoff policy

// kilocode_change start - persistent tool-output pruning when payload is already large
const REQUEST_PRUNE_BYTES = 1_250_000
// kilocode_change end
function mcpResourceBase64Size(value: string) {
  const trimmed = value.replace(/\s/g, "")
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function formatMcpResourceBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`
  return `${Math.ceil(value / (1024 * 1024))} MB`
}
function isOrphanedInterruptedTool(part: SessionV1.ToolPart) {
  // cleanup() marks abandoned tool_use blocks this way after retries/aborts.
  // They are not pending work and must not trigger an assistant-prefill request.
  return part.state.status === "error" && part.state.metadata?.interrupted === true
}

export interface Interface {
  readonly cancel: (sessionID: SessionID, scope?: KiloSessionControl.AbortScope) => Effect.Effect<void> // kilocode_change
  readonly paused: (sessionID: SessionID) => Effect.Effect<boolean> // kilocode_change - wakeup resume refuses a paused session instead of dropping its turn
  // kilocode_change start - carry cancellation across HTTP preflight and the handoff to SessionPrompt
  readonly checkpoint: (sessionID: SessionID) => Effect.Effect<KiloSessionControl.Ticket>
  readonly prompt: (
    input: PromptInput,
    prior?: KiloSessionControl.Ticket,
  ) => Effect.Effect<SessionV1.WithParts, Image.Error | AccountContextError>
  readonly loop: (
    input: LoopInput,
    prior?: KiloSessionControl.Ticket,
  ) => Effect.Effect<SessionV1.WithParts, AccountContextError>
  // kilocode_change end
  readonly shell: (input: ShellInput) => Effect.Effect<SessionV1.WithParts, Session.BusyError | AccountContextError> // kilocode_change
  readonly command: (input: CommandInput) => Effect.Effect<SessionV1.WithParts, Image.Error | Error>
  readonly resolvePromptParts: (template: string) => Effect.Effect<PromptInput["parts"]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPrompt") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const status = yield* SessionStatus.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const processor = yield* SessionProcessor.Service
    const compaction = yield* SessionCompaction.Service
    const plugin = yield* Plugin.Service
    const commands = yield* Command.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const question = yield* Question.Service // kilocode_change - dismiss superseded pending questions through the shared service
    const fsys = yield* FSUtil.Service
    const mcp = yield* MCP.Service
    const lsp = yield* LSP.Service
    const registry = yield* ToolRegistry.Service
    const truncate = yield* Truncate.Service
    const image = yield* Image.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Scope.Scope
    const instruction = yield* Instruction.Service
    const state = yield* SessionRunState.Service
    const drain = yield* SessionDrain.Service // kilocode_change
    const revert = yield* SessionRevert.Service
    const summary = yield* SessionSummary.Service
    const sys = yield* SystemPrompt.Service
    const llm = yield* LLM.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service
    const cache = Option.getOrUndefined(yield* Effect.serviceOption(RepositoryCache.Service)) // kilocode_change
    const { db } = database
    // kilocode_change start
    const ops = Effect.fn("SessionPrompt.ops")(function* (sessionID: SessionID) {
      return {
        cancel: (sessionID: SessionID) => cancel(sessionID),
        resolvePromptParts: (template: string) => resolvePromptParts(template),
        prompt: GoalPolicy.bind(sessionID, (input) => prompt(input).pipe(Effect.catch(Effect.die))),
      } satisfies TaskPromptOps
    })
    // kilocode_change end

    // kilocode_change start
    const control = yield* KiloSessionControl.make
    const checkpoint = (id: SessionID) => control.begin(id, false)
    const cancel: (
      sessionID: SessionID,
      scope?: KiloSessionControl.AbortScope,
      preserve?: boolean,
    ) => Effect.Effect<void> = Effect.fn("SessionPrompt.cancel")(function* (
      sessionID: SessionID,
      scope: KiloSessionControl.AbortScope = "tree",
      preserve = false,
    ) {
      yield* Effect.logInfo("cancel", { "session.id": sessionID })
      ClaudeBackend.abort(sessionID) // kilocode_change - stop the Claude Agent SDK run too
      yield* KiloSessionPrompt.cancelTree({
        sessionID,
        sessions,
        scope,
        drain,
        events,
        cancel: state.cancel,
        stop: (id, work) => control.stop(id, goals.pause(id, preserve && id === sessionID).pipe(Effect.andThen(work))),
      })
    })
    const goals = yield* Goal.make({
      control,
      cancel: (id, preserve) => cancel(id, "tree", preserve),
      create: (input) =>
        Effect.gen(function* () {
          const rev = OptionalTelemetry.revision()
          const binding = yield* sessions.admit(input.sessionID)
          const permit = yield* sessions.telemetry(input.sessionID, binding, rev)
          return yield* prepare(input, true).pipe(
            Effect.scoped,
            Effect.provideService(Current, binding),
            Effect.provideService(OptionalTelemetry.Scope, permit),
          )
        }),
      prompt: (input, ticket) => prompt(input, ticket),
    })
    // kilocode_change end

    // kilocode_change start - preserve configured reference mentions on the Core reference architecture
    const resolveReferenceParts = Effect.fnUntraced(function* (template: string, skip = new Set<string>()) {
      const ctx = yield* InstanceState.context
      const cfg = yield* config.get()
      const refs = KiloConfiguredReference.resolveAll({
        references: cfg.references ?? cfg.reference ?? {},
        directory: ctx.directory,
        worktree: ctx.worktree,
      }).filter((item) => item.kind !== "invalid")
      const parts: Types.DeepMutable<PromptInput["parts"]> = []
      const seen = new Set<string>()
      for (const match of ConfigMarkdown.files(template)) {
        const name = match[1]
        if (!name) continue
        const alias = name.split("/")[0]
        if (!alias || seen.has(alias)) continue
        const reference = refs.find((item) => item.name === alias)
        if (!reference) continue
        seen.add(alias)
        const url = pathToFileURL(reference.path).href
        if (skip.has(url)) continue
        if (reference.kind === "git" && cache) yield* KiloConfiguredReference.ensure(cache, reference) // kilocode_change
        const start = match.index ?? 0
        parts.push({
          type: "file",
          url,
          filename: alias,
          mime: "application/x-directory",
          source: { type: "file", text: { value: match[0], start, end: start + match[0].length }, path: alias },
        })
      }
      return parts
    })
    // kilocode_change end

    const resolvePromptParts = Effect.fn("SessionPrompt.resolvePromptParts")(function* (template: string) {
      const ctx = yield* InstanceState.context
      const roots = yield* resolveReferenceParts(template) // kilocode_change
      const parts: Types.DeepMutable<PromptInput["parts"]> = [{ type: "text", text: template }, ...roots]
      const files = ConfigMarkdown.files(template)
      const seen = new Set<string>()
      const configured = new Set(
        roots.flatMap((part) => (part.type === "file" && part.filename ? [part.filename] : [])),
      ) // kilocode_change
      yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (match) {
          const name = match[1]
          if (!name) return
          // kilocode_change start - configured references were already added above
          const alias = name.split("/")[0]
          if (alias && configured.has(alias)) return
          // kilocode_change end
          if (seen.has(name)) return
          seen.add(name)

          const filepath = name.startsWith("~/")
            ? path.join(os.homedir(), name.slice(2))
            : path.resolve(ctx.worktree, name)

          const info = yield* fsys.stat(filepath).pipe(Effect.option)
          if (Option.isNone(info)) {
            const found = yield* agents.get(name)
            if (found) parts.push({ type: "agent", name: found.name })
            return
          }
          const stat = info.value
          parts.push({
            type: "file",
            url: pathToFileURL(filepath).href,
            filename: name,
            mime: stat.type === "Directory" ? "application/x-directory" : "text/plain",
          })
        }),
        { concurrency: "unbounded", discard: true },
      )
      return parts
    })

    const title = Effect.fn("SessionPrompt.ensureTitle")(function* (input: {
      session: Session.Info
      history: SessionV1.WithParts[]
      providerID: ProviderV2.ID
      modelID: ModelV2.ID
    }) {
      if (input.session.parentID) return
      if (!Session.isDefaultTitle(input.session.title)) return

      // kilocode_change start - Kilo defers titles and owns the context policy
      const built = KiloSessionTitle.build(input.history)
      if (!built) return
      // kilocode_change end

      const ag = yield* agents.get("title")
      if (!ag) return
      const mdl = ag.model
        ? yield* provider.getModel(ag.model.providerID, ag.model.modelID)
        : ((yield* provider.getSmallModel(input.providerID)) ??
          (yield* provider.getModel(input.providerID, input.modelID)))
      const text = yield* llm
        .stream({
          agent: ag,
          user: built.user,
          system: [],
          small: true,
          tools: {},
          model: mdl,
          sessionID: KiloSessionPrompt.titleID(input.session.id), // kilocode_change - isolate title requests from the agent task
          retries: 2,
          messages: built.messages,
        })
        .pipe(
          Stream.filter(LLMEvent.is.textDelta),
          Stream.map((e) => e.text),
          Stream.mkString,
          Effect.orDie,
        )
      const cleaned = text
        .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0)
      if (!cleaned) return
      const t = cleaned.length > 100 ? cleaned.substring(0, 97) + "..." : cleaned
      // kilocode_change start - auto-title mark/re-check owned by KiloSessionPrompt
      const fresh = yield* sessions.get(input.session.id).pipe(Effect.orElseSucceed(() => null))
      if (
        !KiloSessionPrompt.prepareAutoTitle({
          sessionID: input.session.id,
          title: t,
          fresh,
          isDefaultTitle: Session.isDefaultTitle,
        })
      )
        return
      yield* sessions.setTitle({ sessionID: input.session.id, title: t }).pipe(
        Effect.catchCause((cause) => {
          KiloSessionPrompt.clearAutoTitleMark(input.session.id, t)
          return Effect.logError("failed to generate title", { error: Cause.squash(cause) })
        }),
      )
      // kilocode_change end
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: SessionV1.SubtaskPart
      model: Provider.Model
      lastUser: SessionV1.User
      sessionID: SessionID
      session: Session.Info
      msgs: SessionV1.WithParts[]
    }) {
      const { task, model, lastUser, sessionID, session, msgs } = input
      const ctx = yield* InstanceState.context
      const promptOps = yield* ops(sessionID) // kilocode_change
      const { task: taskTool } = yield* registry.named()
      const taskModel = task.model ? yield* getModel(task.model.providerID, task.model.modelID, sessionID) : model
      const taskVariant = task.variant ?? lastUser.model.variant // kilocode_change
      const assistantMessage: SessionV1.Assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        role: "assistant",
        parentID: lastUser.id,
        sessionID,
        mode: task.agent,
        agent: task.agent,
        variant: taskVariant, // kilocode_change
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: taskModel.id,
        providerID: taskModel.providerID,
        time: { created: Date.now() },
      })
      let part: SessionV1.ToolPart = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: assistantMessage.id,
        sessionID: assistantMessage.sessionID,
        type: "tool",
        callID: ulid(),
        tool: TaskTool.id,
        state: {
          status: "running",
          input: {
            prompt: task.prompt,
            description: task.description,
            subagent_type: task.agent,
            command: task.command,
          },
          time: { start: Date.now() },
        },
      })
      const taskArgs = {
        prompt: task.prompt,
        description: task.description,
        subagent_type: task.agent,
        command: task.command,
      }
      yield* plugin.trigger(
        "tool.execute.before",
        { tool: TaskTool.id, sessionID, callID: part.id },
        { args: taskArgs },
      )

      const taskAgent = yield* agents.get(task.agent)
      if (!taskAgent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${task.agent}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
        throw error
      }

      // kilocode_change start - distinguish explicit workflow model selection from the effective subtask model
      const workflow = yield* Effect.gen(function* () {
        if (!task.command) return undefined
        const command = yield* commands.get(task.command)
        if (!command) return undefined
        if (!command.model && !command.variant && !(command.agent && taskAgent.model)) return undefined
        return {
          model: task.model ?? { providerID: taskModel.providerID, modelID: taskModel.id },
          variant: task.variant,
        }
      })
      // kilocode_change end

      let error: Error | undefined
      const taskAbort = new AbortController()
      // kilocode_change start - shared reader for the child session id written by task.ts ctx.metadata (#6321)
      const scope = yield* permission.authorizationScope()
      const grants: NonNullable<Permission.AskOutcome["recheck"]>[] = []
      const authorize = (req: Parameters<Tool.Context["ask"]>[0], managedOnly?: boolean) =>
        KiloSessionPrompt.askPermission({
          permission,
          agents,
          sessions,
          agent: taskAgent,
          session,
          currentOrigins: config.get().pipe(Effect.map((cfg) => cfg.permission_origins)),
          request: { ...req, sessionID, managedOnly: managedOnly ?? req.managedOnly, scope },
          authorized: (outcome) => {
            if (outcome.recheck) grants.push(outcome.recheck)
          },
        }).pipe(Effect.asVoid, Effect.orDie)
      const childID = () => {
        const meta = part.state.status !== "pending" ? part.state.metadata : undefined
        return (meta as { sessionId?: string } | undefined)?.sessionId
      }
      // kilocode_change end
      const result = yield* taskTool
        .execute(taskArgs, {
          agent: task.agent,
          messageID: assistantMessage.id,
          sessionID,
          abort: taskAbort.signal,
          callID: part.callID,
          // kilocode_change start
          extra: {
            namedAgentTypes: [task.agent],
            promptOps,
            workflow, // kilocode_change
          },
          // kilocode_change end
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies SessionV1.ToolPart)
            }),
          // kilocode_change start - resolve permissions at ask time so active tools see config edits
          ask: authorize,
          checkManaged: (req) => authorize(req, true),
          recheck: () => Effect.forEach(grants, (check) => check(), { discard: true }).pipe(Effect.orDie),
          // kilocode_change end
        })
        .pipe(
          Effect.catchCause((cause) => {
            const defect = Cause.squash(cause)
            error = defect instanceof Error ? defect : new Error(String(defect))
            return Effect.logError("subtask execution failed", {
              error,
              agent: task.agent,
              description: task.description,
            })
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              taskAbort.abort()
              assistantMessage.finish = "tool-calls"
              assistantMessage.time.completed = Date.now()
              // kilocode_change start - propagate partial subagent cost on cancel (#6321)
              const cid = childID()
              if (cid) {
                assistantMessage.cost = yield* KiloCostPropagation.childCost(sessions, SessionID.make(cid))
              }
              // kilocode_change end
              yield* sessions.updateMessage(assistantMessage)
              if (part.state.status === "running") {
                yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    error: "Cancelled",
                    time: { start: part.state.time.start, end: Date.now() },
                    metadata: part.state.metadata,
                    input: part.state.input,
                  },
                } satisfies SessionV1.ToolPart)
              }
            }),
          ),
        )

      const attachments = result?.attachments?.map((attachment) => ({
        ...attachment,
        id: PartID.ascending(),
        sessionID,
        messageID: assistantMessage.id,
      }))

      yield* plugin.trigger(
        "tool.execute.after",
        { tool: TaskTool.id, sessionID, callID: part.id, args: taskArgs },
        result,
      )

      assistantMessage.finish = "tool-calls"
      assistantMessage.time.completed = Date.now()
      // kilocode_change start - include subagent total cost on the wrapper message (#6321)
      const cid = result?.metadata?.sessionId ?? childID()
      if (cid) {
        assistantMessage.cost = yield* KiloCostPropagation.childCost(sessions, SessionID.make(cid))
      }
      // kilocode_change end
      yield* sessions.updateMessage(assistantMessage)

      if (result && part.state.status === "running") {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: result.title,
            metadata: result.metadata,
            output: result.output,
            attachments,
            time: { ...part.state.time, end: Date.now() },
          },
        } satisfies SessionV1.ToolPart)
      }

      if (!result) {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            error: error ? `Tool execution failed: ${error.message}` : "Tool execution failed",
            time: {
              start: part.state.status === "running" ? part.state.time.start : Date.now(),
              end: Date.now(),
            },
            metadata: part.state.status === "pending" ? undefined : part.state.metadata,
            input: part.state.input,
          },
        } satisfies SessionV1.ToolPart)
      }

      if (!task.command) return

      const summaryUserMsg: SessionV1.User = {
        id: MessageID.ascending(),
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: lastUser.agent,
        model: lastUser.model,
        editorContext: lastUser.editorContext, // kilocode_change — preserve editor context
      }
      yield* sessions.updateMessage(summaryUserMsg)
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: summaryUserMsg.id,
        sessionID,
        type: "text",
        text: "Summarize the task tool output above and continue with your task.",
        synthetic: true,
      } satisfies SessionV1.TextPart)
    })

    const shellImpl = Effect.fn("SessionPrompt.shellImpl")(function* (
      input: ShellInput,
      ready: Latch.Latch,
      ticket: KiloSessionControl.Ticket, // kilocode_change
    ) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const markReady = ready.open.pipe(Effect.asVoid) // kilocode_change
          const { msg, part, cwd } = yield* Effect.gen(function* () {
            yield* restore(sessions.admit(input.sessionID)) // kilocode_change
            if (!ticket.current()) return yield* Effect.interrupt // kilocode_change
            yield* goals.pause(input.sessionID) // kilocode_change
            const ctx = yield* InstanceState.context
            const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
            if (session.revert) {
              yield* revert.cleanup(session)
            }
            const agent = yield* agents.get(input.agent)
            if (!agent) {
              const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
              const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
              const error = new NamedError.Unknown({ message: `Agent not found: "${input.agent}".${hint}` })
              yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
              throw error
            }
            const model = input.model ?? agent.model ?? (yield* currentModel(input.sessionID))
            if (!ticket.current()) return yield* Effect.interrupt // kilocode_change
            const userMsg: SessionV1.User = {
              id: input.messageID ?? MessageID.ascending(),
              sessionID: input.sessionID,
              time: { created: Date.now() },
              role: "user",
              agent: input.agent,
              model: { providerID: model.providerID, modelID: model.modelID },
            }
            yield* sessions.updateMessage(userMsg)
            const userPart: SessionV1.Part = {
              type: "text",
              id: PartID.ascending(),
              messageID: userMsg.id,
              sessionID: input.sessionID,
              text: "The following tool was executed by the user",
              synthetic: true,
            }
            yield* sessions.updatePart(userPart)

            const msg: SessionV1.Assistant = {
              id: MessageID.ascending(),
              sessionID: input.sessionID,
              parentID: userMsg.id,
              mode: input.agent,
              agent: input.agent,
              cost: 0,
              path: { cwd: ctx.directory, root: ctx.worktree },
              time: { created: Date.now() },
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.modelID,
              providerID: model.providerID,
            }
            yield* sessions.updateMessage(msg)
            const callID = ulid() // kilocode_change - correlate v2 shell events with the persisted tool part
            const started = Date.now()
            const part: SessionV1.ToolPart = {
              type: "tool",
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID: input.sessionID,
              tool: ShellID.ToolID,
              callID, // kilocode_change
              state: {
                status: "running",
                time: { start: started },
                input: { command: input.command },
              },
            }
            yield* sessions.updatePart(part)
            // kilocode_change start - dual-write the v2 shell record so the durable timeline correlates with the tool part
            if (flags.experimentalEventSystem) {
              yield* events.publish(SessionEvent.Shell.Started, {
                sessionID: input.sessionID,
                messageID: SessionMessage.ID.create(),
                timestamp: DateTime.makeUnsafe(started),
                callID: part.callID,
                command: input.command,
              })
            }
            // kilocode_change end
            return { msg, part, cwd: ctx.directory }
          }).pipe(Effect.ensuring(markReady))

          const cfg = yield* config.get()
          const sh = Shell.preferred(cfg.shell)
          const args = Shell.args(sh, input.command, cwd)
          let output = ""
          let aborted = false
          let timeout: string | undefined // kilocode_change

          const finish = Effect.uninterruptible(
            Effect.gen(function* () {
              if (aborted) {
                output += "\n\n" + ["<metadata>", "User aborted the command", "</metadata>"].join("\n")
              }
              if (timeout) output += "\n\n" + ["<metadata>", timeout, "</metadata>"].join("\n") // kilocode_change
              const completed = Date.now()
              // kilocode_change start
              if (flags.experimentalEventSystem) {
                yield* events.publish(SessionEvent.Shell.Ended, {
                  sessionID: input.sessionID,
                  timestamp: DateTime.makeUnsafe(completed),
                  callID: part.callID,
                  output,
                })
              }
              // kilocode_change end
              if (!msg.time.completed) {
                msg.time.completed = completed
                yield* sessions.updateMessage(msg)
              }
              if (part.state.status === "running") {
                part.state = {
                  status: "completed",
                  time: { ...part.state.time, end: completed },
                  input: part.state.input,
                  title: "",
                  metadata: { output },
                  output,
                }
                yield* sessions.updatePart(part)
              }
            }),
          )

          const exit = yield* restore(
            Effect.gen(function* () {
              const shellEnv = yield* plugin.trigger(
                "shell.env",
                { cwd, sessionID: input.sessionID, callID: part.callID },
                { env: {} },
              )
              const cmd = ChildProcess.make(sh, args, {
                cwd,
                extendEnv: false, // kilocode_change
                env: modelEnv({ ...shellEnv.env, TERM: "dumb" }), // kilocode_change
                stdin: "ignore",
                forceKillAfter: "3 seconds",
              })
              yield* sessions.admit(input.sessionID) // kilocode_change
              if (!ticket.current()) yield* Effect.interrupt // kilocode_change
              const handle = yield* spawner.spawn(cmd).pipe(Effect.orDie) // kilocode_change
              // kilocode_change start
              timeout = yield* CommandTimeout.drain(
                handle,
                Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
                  Effect.gen(function* () {
                    output += chunk
                    if (part.state.status === "running") {
                      part.state.metadata = { output }
                      yield* sessions.updatePart(part)
                    }
                  }),
                ),
                "shell command terminated",
              ).pipe(Effect.orDie)
              // kilocode_change end
            }).pipe(Effect.scoped), // kilocode_change
          ).pipe(Effect.exit)

          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
            aborted = true
          }
          yield* finish

          if (Exit.isFailure(exit) && !aborted && !Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause)
          }

          return { info: msg, parts: [part] }
        }),
      )
    })

    const getModel = Effect.fn("SessionPrompt.getModel")(function* (
      providerID: ProviderV2.ID,
      modelID: ModelV2.ID,
      sessionID: SessionID,
    ) {
      const exit = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return exit.value
      if (isInterrupted(exit.cause)) return yield* Effect.interrupt // kilocode_change
      const err = Cause.squash(exit.cause)
      if (Provider.ModelNotFoundError.isInstance(err)) {
        const hint = err.suggestions?.length ? ` Did you mean: ${err.suggestions.join(", ")}?` : ""
        const empty = unavailable(err) ? ` ${unavailable(err)}` : "" // kilocode_change
        yield* events.publish(Session.Event.Error, {
          sessionID,
          error: new NamedError.Unknown({
            message: `Model not found: ${err.providerID}/${err.modelID}.${hint}${empty}`, // kilocode_change
          }).toObject(),
        })
      }
      return yield* Effect.die(err)
    })

    const currentModel = Effect.fnUntraced(function* (sessionID: SessionID) {
      const current = yield* db
        .select({ model: SessionTable.model })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
        .pipe(Effect.orDie)
      if (current?.model) {
        return {
          providerID: ProviderV2.ID.make(current.model.providerID),
          modelID: ModelV2.ID.make(current.model.id),
          ...(current.model.variant && current.model.variant !== "default" ? { variant: current.model.variant } : {}),
        }
      }
      const match = yield* sessions
        .findMessage(sessionID, (m) => m.info.role === "user" && !!m.info.model)
        .pipe(Effect.orDie)
      if (Option.isSome(match) && match.value.info.role === "user") return match.value.info.model
      return yield* provider.defaultModel().pipe(Effect.orDie)
    })

    // kilocode_change start - prepare Goal admission without persisting or cancelling prior work
    const prepare = Effect.fn("SessionPrompt.prepare")(function* (
      input: PromptInput,
      defer = false,
      ticket?: KiloSessionControl.Ticket,
    ) {
      // kilocode_change end
      const agentName = input.agent ?? (yield* sessions.get(input.sessionID).pipe(Effect.orDie)).agent // kilocode_change
      const ag = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!ag) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        if (!defer) yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() }) // kilocode_change - admission failure must not fail the running Goal
        throw error
      }
      const model = input.model ?? ag.model ?? (yield* currentModel(input.sessionID))
      // kilocode_change start - retain the source session variant across Agent Manager's model-less fork handoff
      const stored = !input.model && !ag.model ? model : undefined
      const same = ag.model && model.providerID === ag.model.providerID && model.modelID === ag.model.modelID
      const full =
        !input.variant && ag.variant && same
          ? yield* provider
              .getModel(model.providerID, model.modelID)
              .pipe(Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.succeed(undefined)))
          : undefined
      const variant =
        input.variant ??
        (stored && "variant" in stored && typeof stored.variant === "string" ? stored.variant : undefined) ??
        (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined)
      // kilocode_change end

      const info: SessionV1.User = {
        id: input.messageID ?? MessageID.ascending(),
        role: "user",
        sessionID: input.sessionID,
        time: { created: Date.now() },
        tools: input.tools,
        agent: ag.name,
        model: {
          providerID: model.providerID,
          modelID: model.modelID,
          variant,
        },
        system: input.system,
        format: input.format,
        editorContext: input.editorContext, // kilocode_change
      }

      // kilocode_change start - defer Goal model changes until admission succeeds
      const select = Effect.gen(function* () {
        const current = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        if (
          current.agent !== info.agent ||
          current.model?.providerID !== info.model.providerID ||
          current.model?.id !== info.model.modelID ||
          (current.model?.variant === "default" ? undefined : current.model?.variant) !== info.model.variant
        ) {
          yield* sessions.setAgentModel({
            sessionID: input.sessionID,
            agent: info.agent,
            model: {
              id: info.model.modelID,
              providerID: info.model.providerID,
              variant: info.model.variant ?? "default",
            },
            time: info.time.created,
          })
        }
      })
      if (!defer) yield* select
      // kilocode_change end
      yield* Effect.addFinalizer(() => instruction.clear(info.id))

      type Draft<T> = T extends SessionV1.Part ? Omit<T, "id"> & { id?: string } : never
      const assign = (part: Draft<SessionV1.Part>): SessionV1.Part => ({
        ...part,
        id: part.id ? PartID.make(part.id) : PartID.ascending(),
      })

      const ctx = yield* InstanceState.context // kilocode_change - resolve V1 reference roots for attachment authorization
      const references = KiloConfiguredReference.resolveAll({
        references: (yield* config.get()).reference ?? {},
        directory: ctx.directory,
        worktree: ctx.worktree,
      }).filter((item) => item.kind !== "invalid")

      const referenceContextFromFilePart = Effect.fnUntraced(function* (
        part: Extract<PromptInput["parts"][number], { type: "file" }>,
        filepath: string,
      ) {
        const name = part.filename?.replace(/#\d+(?:-\d*)?$/, "")
        if (!name) return
        const slash = name.indexOf("/")
        if (slash === -1) return

        const reference = references.find((item) => item.name === name.slice(0, slash))
        if (!reference) return
        if (!FSUtil.contains(reference.path, filepath)) return

        return { root: reference.path } // kilocode_change - carry the Core reference root for authorization
      })

      // kilocode_change start
      const networkRestricted = yield* SandboxPolicy.networkRestricted(input.sessionID).pipe(
        Effect.provideService(Config.Service, config),
        Effect.provideService(Database.Service, database),
        Effect.provideService(InstanceRef, Instance.current),
      )
      // kilocode_change end
      const resolvePart: (part: PromptInput["parts"][number]) => Effect.Effect<Draft<SessionV1.Part>[]> = Effect.fn(
        "SessionPrompt.resolveUserPart",
      )(function* (part) {
        if (part.type === "file") {
          if (part.source?.type === "resource") {
            const { clientName, uri } = part.source
            yield* Effect.logInfo("mcp resource", { clientName, uri, mime: part.mime })
            const pieces: Draft<SessionV1.Part>[] = [
              {
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Reading MCP resource: ${part.filename} (${uri})`,
              },
            ]
            // kilocode_change start
            const exit = yield* (
              networkRestricted
                ? Effect.fail(new Error("Sandbox denied MCP resource access"))
                : mcp.readResource(clientName, uri)
            ).pipe(Effect.exit)
            // kilocode_change end
            if (Exit.isSuccess(exit)) {
              const content = exit.value
              if (!content) throw new Error(`Resource not found: ${clientName}/${uri}`)
              const items = Array.isArray(content.contents) ? content.contents : [content.contents]
              for (const c of items) {
                if (!c || typeof c !== "object") continue
                if ("text" in c && typeof c.text === "string" && c.text) {
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: c.text,
                  })
                } else if ("blob" in c && typeof c.blob === "string" && c.blob) {
                  const mime = "mimeType" in c && typeof c.mimeType === "string" ? c.mimeType : part.mime
                  const filename = "uri" in c && typeof c.uri === "string" ? c.uri : part.filename
                  const size = mcpResourceBase64Size(c.blob)
                  if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) is not a supported attachment type]`,
                    })
                    continue
                  }
                  if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) exceeds ${formatMcpResourceBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
                    })
                    continue
                  }
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `[Binary MCP resource attached: ${filename ?? uri} (${mime})]`,
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "file",
                    mime,
                    filename,
                    url: `data:${mime};base64,${c.blob}`,
                  })
                }
              }
            } else {
              if (defer && isInterrupted(exit.cause)) return yield* Effect.interrupt // kilocode_change - preserve Goal admission cancellation
              const error = Cause.squash(exit.cause)
              if (defer) return yield* Effect.die(error) // kilocode_change - reject invalid Goal attachments during admission
              yield* Effect.logError("failed to read MCP resource", { error, clientName, uri })
              const message = error instanceof Error ? error.message : String(error)
              pieces.push({
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Failed to read MCP resource ${part.filename}: ${message}`,
              })
            }
            return pieces
          }
          const url = new URL(part.url)
          switch (url.protocol) {
            case "data:":
              if (part.mime === "text/plain") {
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: decodeDataUrl(part.url),
                  },
                  { ...part, messageID: info.id, sessionID: input.sessionID },
                ]
              }
              // kilocode_change start - normalize user image data before persistence
              if (KiloAttachment.classify(part.mime) === "raster") {
                const file: MessageV2.FilePart = {
                  ...part,
                  id: part.id ? PartID.make(part.id) : PartID.ascending(),
                  messageID: info.id,
                  sessionID: input.sessionID,
                }
                return [yield* image.normalize(file).pipe(Effect.orDie)]
              }
              // kilocode_change end
              break
            // kilocode_change start - resolve @-mentioned past chats into transcript context
            case "session:":
              return yield* SessionTranscript.resolve(part, {
                messageID: info.id,
                sessionID: input.sessionID,
                sessions,
              })
            // kilocode_change end
            case "file:": {
              yield* Effect.logInfo("file", { mime: part.mime })
              const filepath = fileURLToPath(part.url)
              // kilocode_change start
              const reference = yield* referenceContextFromFilePart(part, filepath)
              // kilocode_change end
              const mime = (yield* fsys.isDir(filepath)) ? "application/x-directory" : part.mime

              const { read } = yield* registry.named()
              // kilocode_change start - authorize prompt attachments like model-issued read calls
              const controller = new AbortController()
              const ask: Tool.Context["ask"] = (request) =>
                Effect.gen(function* () {
                  const session = yield* sessions.get(input.sessionID)
                  yield* KiloSessionPrompt.askPermission({
                    permission,
                    agents,
                    sessions,
                    agent: ag,
                    session,
                    request: {
                      ...request,
                      sessionID: input.sessionID,
                    },
                  })
                }).pipe(Effect.orDie)
              const ctx = (extra?: Tool.Context["extra"]): Tool.Context => ({
                sessionID: input.sessionID,
                abort: controller.signal,
                agent: ag.name,
                messageID: info.id,
                extra: { ...extra, referenceRoot: reference?.root, includeInstructions: false, denyDirectory: true },
                messages: [],
                metadata: () => Effect.void,
                ask,
              })
              // kilocode_change end
              const execRead = (args: Parameters<typeof read.execute>[0], extra?: Tool.Context["extra"]) => {
                return read
                  .execute(args, ctx(extra)) // kilocode_change - enforce read and external_directory permissions
                  .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))
              }

              if (mime === "text/plain") {
                let offset: number | undefined
                let limit: number | undefined
                const range = { start: url.searchParams.get("start"), end: url.searchParams.get("end") }
                if (range.start != null) {
                  const filePathURI = part.url.split("?")[0]
                  let start = parseInt(range.start)
                  let end = range.end ? parseInt(range.end) : undefined
                  if (start === end) {
                    const symbols = yield* lsp.documentSymbol(filePathURI).pipe(Effect.catch(() => Effect.succeed([])))
                    for (const symbol of symbols) {
                      let r: LSP.Range | undefined
                      if ("range" in symbol) r = symbol.range
                      else if ("location" in symbol) r = symbol.location.range
                      if (r?.start?.line && r?.start?.line === start) {
                        start = r.start.line
                        end = r?.end?.line ?? start
                        break
                      }
                    }
                  }
                  offset = Math.max(start, 1)
                  if (end) limit = end - (offset - 1)
                }
                const args = { filePath: filepath, offset, limit }
                const pieces: Draft<SessionV1.Part>[] = [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                ]
                const exit = yield* provider.getModel(info.model.providerID, info.model.modelID).pipe(
                  Effect.flatMap((mdl) => execRead(args, { model: mdl })),
                  Effect.exit,
                )
                if (Exit.isSuccess(exit)) {
                  const result = exit.value
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: result.output,
                  })
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((a) => ({
                        ...a,
                        synthetic: true,
                        filename: a.filename ?? part.filename,
                        messageID: info.id,
                        sessionID: input.sessionID,
                      })),
                    )
                  } else {
                    pieces.push({ ...part, mime, messageID: info.id, sessionID: input.sessionID })
                  }
                } else {
                  if (defer && isInterrupted(exit.cause)) return yield* Effect.interrupt // kilocode_change - preserve Goal admission cancellation
                  const error = Cause.squash(exit.cause)
                  if (defer) return yield* Effect.die(error) // kilocode_change - reject invalid Goal attachments during admission
                  yield* Effect.logError("failed to read file", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  })
                }
                return pieces
              }

              if (mime === "application/x-directory") {
                const args = { filePath: filepath }
                const exit = yield* execRead(args).pipe(Effect.exit)
                if (Exit.isFailure(exit)) {
                  if (defer && isInterrupted(exit.cause)) return yield* Effect.interrupt // kilocode_change - preserve Goal admission cancellation
                  const error = Cause.squash(exit.cause)
                  if (defer) return yield* Effect.die(error) // kilocode_change - reject invalid Goal attachments during admission
                  yield* Effect.logError("failed to read directory", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  return [
                    {
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                    },
                  ]
                }
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: exit.value.output,
                  },
                  { ...part, mime, messageID: info.id, sessionID: input.sessionID },
                ]
              }

              // kilocode_change start - authorize metadata, then reopen and verify before consuming bytes
              const access = yield* Effect.gen(function* () {
                const file = yield* KiloReadObject.file(filepath)
                const instance = yield* InstanceState.context
                const context = ctx()
                const explicit = reference ? yield* KiloReference.path(fsys, reference.root, file.target) : false
                const referenced =
                  explicit || (yield* KiloReference.contains({ fs: fsys, references, target: file.target }))
                yield* assertExternalDirectoryEffect(context, file.target, { bypass: referenced, kind: "file" })
                yield* context.ask({
                  permission: "read",
                  patterns: [...new Set([filepath, file.target].map((item) => path.relative(instance.worktree, item)))],
                  always: ["*"],
                  metadata: {},
                })

                // kilocode_change start - every image/* attachment keeps the base64 cap it had before, so a
                // huge .svg or .ico cannot be read unbounded into memory; only Photon normalization below is
                // restricted to rasters, since that is the part that cannot decode markup/icon formats.
                return yield* KiloReadObject.use(file, (bound) =>
                  Effect.gen(function* () {
                    const limit = mime.startsWith("image/")
                      ? ((yield* config.get()).attachment?.image?.max_base64_bytes ?? Image.MAX_BASE64_BYTES)
                      : undefined
                    const raw = limit === undefined ? undefined : Math.floor(limit / 4) * 3 + 1
                    const bytes = yield* Effect.tryPromise({
                      try: (signal) => bound.read(raw, AbortSignal.any([context.abort, signal])),
                      catch: (err) => (err instanceof Error ? err : new Error(String(err))),
                    })
                    if (limit !== undefined) {
                      const encoded = Math.ceil(bytes.byteLength / 3) * 4
                      if (encoded > limit) {
                        return yield* Effect.fail(
                          new Image.SizeError({
                            bytes: encoded,
                            max: limit,
                            width: 0,
                            height: 0,
                            max_width: 0,
                            max_height: 0,
                          }),
                        )
                      }
                    }
                    const file: MessageV2.FilePart = {
                      id: part.id ? PartID.make(part.id) : PartID.ascending(),
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "file",
                      url: `data:${mime};base64,${bytes.toString("base64")}`,
                      mime,
                      filename: part.filename!,
                      source: part.source,
                    }
                    return KiloAttachment.classify(mime) === "raster" ? yield* image.normalize(file) : file
                  }),
                )
                // kilocode_change end
              }).pipe(Effect.exit)
              if (Exit.isFailure(access)) {
                if (defer && isInterrupted(access.cause)) return yield* Effect.interrupt
                const error = Cause.squash(access.cause)
                if (defer) return yield* Effect.die(error)
                if (
                  error instanceof Image.InvalidDataUrlError ||
                  error instanceof Image.DecodeError ||
                  error instanceof Image.SizeError
                )
                  return yield* Effect.die(error)
                yield* Effect.logError("failed to read file", { error, filepath })
                const message = error instanceof Error ? error.message : String(error)
                yield* events.publish(Session.Event.Error, {
                  sessionID: input.sessionID,
                  error: new NamedError.Unknown({ message }).toObject(),
                })
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  },
                ]
              }
              // kilocode_change end
              return [
                {
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "text",
                  synthetic: true,
                  text: `Called the Read tool with the following input: {"filePath":"${filepath}"}`,
                },
                access.value, // kilocode_change - retain the attachment read through the authorized object
              ]
            }
          }
        }

        if (part.type === "agent") {
          const perm = Permission.evaluate("task", part.name, ag.permission)
          const hint = perm.action === "deny" ? " . Invoked by user; guaranteed to exist." : ""
          return [
            { ...part, messageID: info.id, sessionID: input.sessionID },
            {
              messageID: info.id,
              sessionID: input.sessionID,
              type: "text",
              synthetic: true,
              text:
                " Use the above message and context to generate a prompt and call the task tool with subagent: " +
                part.name +
                hint,
            },
          ]
        }

        return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
      })

      // kilocode_change start - expand references from direct prompt text, not only command templates
      const submittedParts: Types.DeepMutable<PromptInput["parts"]> = [...input.parts]
      const attached = new Set(
        input.parts.flatMap((part) =>
          part.type === "file" && part.mime === "application/x-directory" ? [part.url] : [],
        ),
      )
      for (const part of input.parts) {
        if (part.type !== "text" || part.synthetic) continue
        for (const reference of yield* resolveReferenceParts(part.text, attached)) {
          if (reference.type === "file" && attached.has(reference.url)) continue
          if (reference.type === "file") {
            attached.add(reference.url)
          }
          submittedParts.push(reference)
        }
      }
      // kilocode_change end

      // kilocode_change start - asText relabels SVG as source text; it is not an image mime any provider accepts
      const resolvedParts = yield* Effect.forEach(submittedParts.map(KiloAttachment.asText), resolvePart, {
        concurrency: "unbounded",
      }).pipe(Effect.map((x) => x.flat().map(assign)))
      // kilocode_change end

      yield* plugin.trigger(
        "chat.message",
        {
          sessionID: input.sessionID,
          agent: input.agent,
          model: input.model,
          messageID: input.messageID,
          variant: input.variant,
        },
        { message: info, parts: resolvedParts },
      )

      // kilocode_change - kilo normalizes images inside resolvePart, so there is no separate normalization pass here (unlike upstream)
      const parts = resolvedParts

      const parsed = decodeMessageInfo(info, { errors: "all", propertyOrder: "original" })
      if (Exit.isFailure(parsed)) {
        yield* Effect.logError("invalid user message before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          agent: info.agent,
          model: info.model,
          cause: Cause.pretty(parsed.cause),
        })
      }
      for (const [index, part] of parts.entries()) {
        const p = decodeMessagePart(part, { errors: "all", propertyOrder: "original" })
        if (Exit.isSuccess(p)) continue
        yield* Effect.logError("invalid user part before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          partID: part.id,
          partType: part.type,
          index,
          cause: Cause.pretty(p.cause),
          part,
        })
      }

      // kilocode_change start - commit the prepared Goal message only after cancellation fences
      return Effect.gen(function* () {
        yield* sessions.admit(input.sessionID)
        if (ticket && !ticket.current()) return yield* Effect.interrupt
        if (defer) yield* select
        yield* sessions.updateMessage(info)
        for (const part of parts) yield* sessions.updatePart(part)

        return { info, parts }
      })
      // kilocode_change end
    }) // kilocode_change - scope preparation and persistence together for normal prompts

    // kilocode_change start - intake may wait for an earlier prompt before touching attachments or history
    const createUserMessage = Effect.fnUntraced(function* (input: PromptInput, ticket: KiloSessionControl.Ticket) {
      if (!ticket.current()) return yield* Effect.interrupt
      const rev = OptionalTelemetry.revision()
      const binding = yield* sessions.admit(input.sessionID)
      const permit = yield* sessions.telemetry(input.sessionID, binding, rev)
      if (!ticket.current()) return yield* Effect.interrupt
      return yield* prepare(input, false, ticket).pipe(
        Effect.flatten,
        Effect.scoped,
        Effect.provideService(Current, binding),
        Effect.provideService(OptionalTelemetry.Scope, permit),
      )
    })
    // kilocode_change end

    // kilocode_change start
    const prompt: (
      input: PromptInput,
      prior?: KiloSessionControl.Ticket,
      force?: boolean,
    ) => Effect.Effect<SessionV1.WithParts, Image.Error | AccountContextError> = Effect.fn("SessionPrompt.prompt")(
      function* (input: PromptInput, prior?: KiloSessionControl.Ticket, force?: boolean) {
        const before = prior ?? (yield* checkpoint(input.sessionID))
        yield* sessions.admit(input.sessionID)
        if (!before.current()) return yield* Effect.interrupt
        const background = KiloSessionControl.background(input.parts)
        // kilocode_change - a real user message takes priority over an active goal
        // for its turn but must not pause the goal; the goal loop resumes after it.
        const human = input.parts.some((part) => part.type !== "text" || !part.synthetic)
        const resume = force ?? (input.noReply !== true && human)
        const ticket = resume ? yield* control.begin(input.sessionID, true, before) : before
        // kilocode_change end
        const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        yield* revert.cleanup(session)
        // kilocode_change start - recover interrupted Kilo turns before accepting a follow-up
        yield* KiloSessionPrompt.recoverDanglingAssistant({ sessionID: input.sessionID, status, sessions })
        yield* KiloSessionPrompt.recoverProviderFinishError({ sessionID: input.sessionID, status, sessions })
        yield* KiloSessionPrompt.recoverFailedAssistant({ sessionID: input.sessionID, status, sessions })
        // kilocode_change end
        // kilocode_change start
        const message = yield* background
          ? createUserMessage(input, ticket)
          : KiloSessionPrompt.intake(input.sessionID, createUserMessage(input, ticket))
        // kilocode_change end
        yield* sessions.touch(input.sessionID)

        const permissions: PermissionV1.Rule[] = []
        for (const [t, enabled] of Object.entries(input.tools ?? {})) {
          if (t === "*" && enabled && !(yield* permission.canEnableUnrestricted())) continue // kilocode_change
          permissions.push({ permission: t, action: enabled ? "allow" : "deny", pattern: "*" })
        }
        if (permissions.length > 0) {
          // kilocode_change start - preserve inherited task restrictions while refreshing prompt tool toggles
          const merged = KiloSessionPrompt.mergeToolPermissions({
            existing: session.permission ?? [],
            toggles: permissions,
          })
          session.permission = merged
          yield* sessions.setPermission({ sessionID: session.id, permission: merged })
          // kilocode_change end
        }

        // kilocode_change start — register the queued follow-up before dismissing blockers.
        // Otherwise the old turn can resume from a dismissed question and start another
        // LLM step before hasFollowup observes the replacement prompt.
        if (!ticket.running()) return message
        const dismiss = Effect.gen(function* () {
          yield* Effect.promise(() => Suggestion.dismissAll(input.sessionID)).pipe(Effect.orDie)
          // Background results must wait for the user's answer, not dismiss it.
          if (background) return
          yield* question.dismissAll(input.sessionID)
        })
        if (input.noReply === true) {
          yield* dismiss
          return message
        }
        // Tell the parent when a human steers this subagent; only a turn that will run counts.
        const steer = { session, parts: input.parts, messageID: message.info.id }
        yield* KiloSessionSteering.notify({ ...steer, config, flags, database })
        // Queue tails and runner fibers can resume outside the HTTP request's
        // ambient instance context; bridge both Effect refs and legacy ALS.
        const bridge = yield* EffectBridge.make()
        if (!ticket.running()) return message
        return yield* KiloSessionPromptQueue.enqueue(
          input.sessionID,
          message.info.id,
          bridge.run(
            loop(
              { sessionID: input.sessionID, snapshotInitialization: input.snapshotInitialization },
              ticket,
              false, // A queued prompt must not unpause the session.
            ).pipe(Effect.catchTag("NotFoundError", Effect.die)),
          ), // kilocode_change
          bridge.run(lastAssistant(input.sessionID).pipe(Effect.orDie)),
          dismiss,
          !background,
        )
        // kilocode_change end
      },
      Effect.catchTag("NotFoundError", Effect.die),
      (work, input) => drain.track(input.sessionID, work), // kilocode_change
    )

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID, empty?: Effect.Effect<never>) {
      // kilocode_change start - retry when cancel races before shellImpl writes messages
      for (let attempt = 0; attempt < 10; attempt++) {
        const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user")
        if (Option.isSome(match)) return match.value
        const msgs = yield* sessions.messages({ sessionID, limit: 1 })
        if (msgs.length > 0) return msgs[0]
        yield* Effect.sleep("50 millis")
      }
      if (empty) return yield* empty
      // kilocode_change end
      throw new Error("Impossible")
    })

    // kilocode_change — mutable close-reason per session, set by runLoop and read by loop
    const closeReasons = new Map<string, KiloSession.CloseReason>()

    // kilocode_change start - retain request-scoped snapshot initialization policy
    const runLoop = Effect.fn("SessionPrompt.run")(function* (input: LoopInput) {
      const sessionID = input.sessionID
      // kilocode_change end
      // kilocode_change — cache environment details per turn (prompt caching)
      const envCache: KiloSessionPrompt.EnvCache = {}
      const memoryCache = KiloSessionPrompt.memoryCache() // kilocode_change
      const board = BoardContext.cache() // kilocode_change
      closeReasons.delete(sessionID) // kilocode_change
      let compactionAttempts = 0 // kilocode_change - cap compaction attempts per turn to avoid infinite loops
      const ctx = yield* InstanceState.context
      let structured: unknown
      let step = 0
      const session = yield* sessions.get(sessionID).pipe(Effect.orDie)

      while (true) {
        yield* sessions.admit(sessionID) // kilocode_change - queued or multi-step work must still match the current billing scope
        yield* status.set(sessionID, { type: "busy" })
        yield* Effect.logInfo("loop", { "session.id": sessionID, step })

        // kilocode_change start - provide the upstream Effect database to Kilo's retained prompt loop
        let msgs = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
          Effect.provideService(Database.Service, database),
        )
        // kilocode_change end
        msgs = KiloSessionPromptQueue.scope(sessionID, msgs) // kilocode_change - hide later queued prompts
        msgs = KiloSessionPrompt.trimBeforeLastSummary(msgs) // kilocode_change - trim on any completed summary (e.g. manual /compact against a text user)

        // kilocode_change start - select loop state by chronology after retained-tail projection
        const latest = KiloSessionMessageOrder.latest(msgs)
        const { user: lastUser, assistant: lastAssistant, finished: lastFinished, tasks } = latest
        // kilocode_change end

        if (input.resume && step === 0 && KiloSessionContinuation.target(msgs) !== input.resume) break // kilocode_change
        if (!lastUser) throw new Error("No user message found in stream. This should never happen.")

        const lastAssistantMsg = msgs.findLast(
          (msg) => msg.info.role === "assistant" && msg.info.id === lastAssistant?.id,
        )
        // kilocode_change start - compare chronology, not generated IDs
        const userBeforeAssistant =
          latest.userMessage &&
          latest.assistantMessage &&
          KiloSessionMessageOrder.compare(latest.userMessage, latest.assistantMessage) < 0
        // kilocode_change end
        // kilocode_change start - carry local review command marker into LLM telemetry
        const telemetry =
          KiloSessionProcessor.extractReviewTelemetry(
            msgs.findLast((m) => m.info.role === "user" && m.info.id === lastUser.id)?.parts ?? [],
          ) ?? KiloSessionProcessor.extractSuggestionReviewTelemetry(lastAssistantMsg?.parts ?? [])
        // kilocode_change end

        // kilocode_change start - Claude Agent SDK sessions own their agent loop
        if (lastUser.model.providerID === ClaudeBackend.PROVIDER_ID) {
          const claude = yield* agents.get(lastUser.agent)
          if (!claude) {
            const error = new NamedError.Unknown({ message: `Agent not found: "${lastUser.agent}".` })
            yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
            throw error
          }
          const claudeParts = msgs.findLast((m) => m.info.role === "user" && m.info.id === lastUser.id)?.parts ?? []
          yield* ClaudeBackend.run({
            session,
            user: lastUser,
            prompt: claudeParts
              .filter((part): part is SessionV1.TextPart => part.type === "text" && !part.synthetic)
              .map((part) => part.text)
              .join("\n\n"),
            agent: claude,
            cwd: ctx.directory,
            root: ctx.worktree,
            sessions,
            permission,
            questions: question,
          })
          break
        }
        // kilocode_change end

        // Some providers return "stop" even when the assistant message contains
        // tool calls. Keep the loop running so tool results can be sent back to
        // the model, but ignore cleanup-marked interrupted orphans.
        const hasToolCalls =
          lastAssistantMsg?.parts.some(
            (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
          ) ?? false

        // kilocode_change start - plan_exit is a hard stop before another model call
        if (
          lastAssistant?.finish &&
          hasToolCalls &&
          lastAssistant.parentID === lastUser.id &&
          userBeforeAssistant &&
          KiloSessionPrompt.shouldAskPlanFollowup({ messages: msgs, abort: AbortSignal.any([]) })
        ) {
          const permit = OptionalTelemetry.current()
          const action = yield* Effect.promise((signal) =>
            KiloSessionPrompt.askPlanFollowup({ sessionID, messages: msgs, abort: signal, question, permit }),
          )
          if (action === "continue") continue
          yield* Effect.logInfo("exiting loop", { "session.id": sessionID })
          break
        }
        // kilocode_change end

        if (
          lastAssistant?.finish &&
          !["tool-calls"].includes(lastAssistant.finish) &&
          lastAssistant.id !== input.resume && // kilocode_change
          !hasToolCalls &&
          lastAssistant.parentID === lastUser.id && // kilocode_change - unrelated later assistants do not answer this turn
          userBeforeAssistant // kilocode_change - compare chronology, not generated IDs
        ) {
          const orphan = lastAssistantMsg?.parts.find(
            (part): part is MessageV2.ToolPart => part.type === "tool" && isOrphanedInterruptedTool(part),
          )
          if (orphan) {
            yield* Effect.logWarning("loop exit with orphaned interrupted tool", {
              "session.id": sessionID,
              messageID: lastAssistant.id,
              tool: orphan.tool,
              callID: orphan.callID,
            })
          }
          yield* Effect.logInfo("exiting loop", { "session.id": sessionID })
          break
        }

        step++

        const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
        const task = tasks.pop()

        if (task?.type === "subtask") {
          yield* handleSubtask({ task, model, lastUser, sessionID, session, msgs })
          continue
        }

        if (task?.type === "compaction") {
          // kilocode_change start - an interrupted compaction must not stay pending
          const result = yield* compaction
            .process({
              messages: msgs,
              parentID: task.messageID,
              sessionID,
              auto: task.auto,
              overflow: task.overflow,
            })
            .pipe(
              Effect.onInterrupt(() =>
                KiloSessionPrompt.settleCompaction({ sessions, sessionID, parentID: task.messageID }),
              ),
            )
          // kilocode_change end
          // kilocode_change start - compaction.process returns "stop" after
          // setting a terminal error on the summary message: either a
          // ContextOverflowError or the empty-summary APIError; surface as turn error
          if (result === "stop") {
            closeReasons.set(sessionID, "error")
            break
          }
          // kilocode_change end
          continue
        }

        if (
          lastFinished &&
          lastFinished.summary !== true &&
          (yield* compaction.isOverflow({ tokens: lastFinished.tokens, model }))
        ) {
          // kilocode_change start
          const guard = KiloSessionPrompt.guardCompactionAttempt({
            sessionID,
            attempts: compactionAttempts,
            closeReasons,
            message: lastFinished,
          })
          if (guard.exhausted) {
            // lastFinished is a prior turn's assistant — record exhaustion on the
            // message whose size tipped us past the compaction cap.
            yield* sessions.updateMessage(lastFinished)
            yield* events.publish(Session.Event.Error, { sessionID, error: guard.error })
            break
          }
          compactionAttempts++
          // kilocode_change end
          yield* compaction.create({
            sessionID,
            agent: lastUser.agent,
            model: lastUser.model,
            auto: true,
            overflow: false,
          }) // kilocode_change
          continue
        }

        const agent = yield* agents.get(lastUser.agent)
        if (!agent) {
          const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
          const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
          const error = new NamedError.Unknown({ message: `Agent not found: "${lastUser.agent}".${hint}` })
          yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
          throw error
        }
        const maxSteps = agent.steps ?? Infinity
        const isLastStep = step >= maxSteps
        msgs = yield* SessionReminders.apply({ messages: msgs, agent, session }).pipe(
          Effect.provideService(RuntimeFlags.Service, flags),
          Effect.provideService(FSUtil.Service, fsys),
          Effect.provideService(Session.Service, sessions),
        )

        const msg: MessageV2.Assistant = {
          id: MessageID.ascending(),
          parentID: lastUser.id,
          role: "assistant",
          mode: agent.name,
          agent: agent.name,
          variant: lastUser.model.variant,
          path: { cwd: ctx.directory, root: ctx.worktree },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: model.id,
          providerID: model.providerID,
          time: { created: Date.now() },
          sessionID,
        }
        yield* sessions.updateMessage(msg)
        const finalize = Effect.gen(function* () {
          if (msg.time.completed) return
          msg.error ??= MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
            providerID: msg.providerID,
            aborted: true,
          })
          msg.time.completed = Date.now()
          yield* sessions.updateMessage(msg)
        })
        const handle = yield* processor
          .create({
            assistantMessage: msg,
            sessionID,
            model,
            telemetry, // kilocode_change
            snapshotInitialization: input.snapshotInitialization, // kilocode_change
          })
          .pipe(Effect.onInterrupt(() => finalize))

        const outcome: "break" | "continue" = yield* Effect.gen(function* () {
          const lastUserMsg = msgs.findLast((m) => m.info.role === "user")
          const namedAgentTypes = lastUserMsg?.parts.flatMap((p) => (p.type === "agent" ? [p.name] : [])) ?? [] // kilocode_change
          const promptOps = yield* ops(sessionID) // kilocode_change

          // kilocode_change start
          const notify = BoardContext.allowed({ session, agent, user: lastUser })
            ? yield* BoardContext.notifier({ cache: board, session, agent, user: lastUser }).pipe(
                Effect.provideService(Config.Service, config),
                Effect.provideService(Database.Service, database),
                Effect.provideService(Agent.Service, agents),
                Effect.provideService(Session.Service, sessions),
                Effect.provideService(RuntimeFlags.Service, flags),
              )
            : undefined
          // kilocode_change end
          const tools = yield* SessionTools.resolve({
            agent,
            session,
            model,
            processor: handle,
            namedAgentTypes, // kilocode_change
            messages: msgs,
            promptOps,
            goalOps: goals, // kilocode_change
            memoryCache, // kilocode_change
            notify, // kilocode_change
          }).pipe(
            Effect.provideService(Plugin.Service, plugin),
            Effect.provideService(Permission.Service, permission),
            Effect.provideService(Agent.Service, agents), // kilocode_change
            Effect.provideService(Session.Service, sessions), // kilocode_change
            Effect.provideService(ToolRegistry.Service, registry),
            Effect.provideService(MCP.Service, mcp),
            Effect.provideService(Truncate.Service, truncate),
            // kilocode_change start - provide services used by session tool resolution
            Effect.provideService(Config.Service, config),
            Effect.provideService(Provider.Service, provider),
            Effect.provideService(Database.Service, database),
            Effect.provideService(RuntimeFlags.Service, flags),
            // kilocode_change end
          )

          if (lastUser.format?.type === "json_schema") {
            tools["StructuredOutput"] = createStructuredOutputTool({
              schema: lastUser.format.schema,
              onSuccess(output) {
                structured = output
              },
            })
          }

          if (step === 1)
            yield* summary.summarize({ sessionID, messageID: lastUser.id }).pipe(Effect.ignore, Effect.forkIn(scope))

          yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })

          // kilocode_change start — ephemeral context injection + post-summary
          // media strip (keeps outgoing body under the gateway body-size limit
          // even when filterCompacted couldn't trim the pre-summary history).
          KiloSessionPrompt.injectEditorContext({ msgs, session, sessionID, cache: envCache })
          msgs = KiloSessionPrompt.maybeStripHistoricalMedia(msgs)
          // kilocode_change end

          // kilocode_change start - persistently prune stale tool outputs when payload is already large
          const [skills, env, mem, instructions, mcpInstructions] = yield* Effect.all([
            sys.skills(agent),
            sys.environment(model, lastUser.editorContext), // kilocode_change
            KiloSessionPrompt.memoryInject({ ctx, sessionID, record: step === 1, cache: memoryCache }), // kilocode_change
            instruction.system().pipe(Effect.orDie),
            sys.mcp(agent, session.permission),
          ])
          let modelMsgs = yield* MessageV2.toModelMessagesEffect(msgs, model).pipe(
            Effect.provideService(Database.Service, database),
          )
          const size = Buffer.byteLength(JSON.stringify(modelMsgs))
          if (size > REQUEST_PRUNE_BYTES) {
            // prune marks cleared outputs on msgs, so re-convert only when it cleared something
            const cleared = yield* compaction.prune({ sessionID, reason: "payload-limit", messages: msgs })
            if (cleared > 0)
              modelMsgs = yield* MessageV2.toModelMessagesEffect(msgs, model).pipe(
                Effect.provideService(Database.Service, database),
              )
            const nextSize = cleared > 0 ? Buffer.byteLength(JSON.stringify(modelMsgs)) : size
            if (nextSize > REQUEST_PRUNE_BYTES)
              yield* Effect.logWarning("payload still large after pruning", {
                "session.id": sessionID,
                size: nextSize,
              })
          }
          // kilocode_change end
          const system = [
            ...env,
            ...mem, // kilocode_change
            ...(tools.board_read && notify ? [BoardContext.instructions] : []), // kilocode_change
            ...instructions,
            ...(mcpInstructions ? [mcpInstructions] : []),
            ...(skills ? [skills] : []),
          ]
          const format = lastUser.format ?? { type: "text" as const }
          if (format.type === "json_schema") system.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
          const result = yield* handle.process({
            // kilocode_change start - keep Ask/Plan tool filtering hardened against session allows
            user: lastUser,
            agent,
            permission: KiloSessionPrompt.guardPermissions({ agent, session }),
            // kilocode_change end
            sessionID,
            parentSessionID: session.parentID,
            system,
            messages: [
              ...modelMsgs,
              ...KiloSessionContinuation.context(!!input.resume && step === 1), // kilocode_change
              ...(isLastStep ? [{ role: "user" as const, content: MAX_STEPS_PROMPT }] : []), // kilocode_change - avoid provider-incompatible assistant prefill
            ],
            tools,
            model,
            toolChoice: format.type === "json_schema" ? "required" : undefined,
            // kilocode_change start - provider-reported context size feeds the output-token cap
            // (see KiloLLM.capOutputTokens); summaries and trailing unfinished assistants invalidate it.
            reportedContextTokens: KiloSessionOverflow.baseline({
              assistant: lastAssistant,
              finished: lastFinished,
            }),
            // kilocode_change end
          })

          // kilocode_change start - persist a lightweight marker when this assistant step had memory context
          const marker = KiloSessionPrompt.memoryPart({ sessionID, message: handle.message, cache: memoryCache })
          if (marker) yield* sessions.updatePart(marker)
          // kilocode_change end

          if (structured !== undefined) {
            handle.message.structured = structured
            handle.message.finish = handle.message.finish ?? "stop"
            yield* sessions.updateMessage(handle.message)
            return "break" as const
          }

          const finished = handle.message.finish && !["tool-calls", "unknown"].includes(handle.message.finish)
          if (finished && !handle.message.error) {
            if (handle.message.finish === "content-filter") {
              handle.message.error = new SessionV1.ContentFilterError({
                message: "The response was blocked by the provider's content filter",
              }).toObject()
              yield* sessions.updateMessage(handle.message)
              yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
              closeReasons.set(sessionID, "error") // kilocode_change - retain Kilo close-reason propagation
              return "break" as const
            }
            if (format.type === "json_schema") {
              handle.message.error = new MessageV2.StructuredOutputError({
                message: "Model did not produce structured output",
                retries: 0,
              }).toObject()
              yield* sessions.updateMessage(handle.message)
              return "break" as const
            }
            // kilocode_change start
            if (handle.message.finish === "error") {
              KiloSessionProcessor.providerFinishError(handle.message)
              yield* sessions.updateMessage(handle.message)
              closeReasons.set(sessionID, "error")
              return "break" as const
            }
            // kilocode_change end
          }

          // kilocode_change start
          if (result === "stop") {
            if (handle.message.error) closeReasons.set(sessionID, "error")
            return "break" as const
          }
          // kilocode_change end
          if (result === "compact") {
            // kilocode_change start
            const parts = yield* MessageV2.parts(handle.message.id).pipe(
              Effect.provideService(Database.Service, database),
            )
            const tools = parts.some(
              (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
            )
            if (!handle.message.finish || ["tool-calls", "unknown"].includes(handle.message.finish) || tools) {
              const guard = KiloSessionPrompt.guardCompactionAttempt({
                sessionID,
                attempts: compactionAttempts,
                closeReasons,
                message: handle.message,
              })
              if (guard.exhausted) {
                yield* sessions.updateMessage(handle.message)
                yield* events.publish(Session.Event.Error, { sessionID, error: guard.error })
                return "break" as const
              }
              compactionAttempts++
              yield* compaction.create({
                sessionID,
                agent: lastUser.agent,
                model: lastUser.model,
                auto: true,
                overflow: handle.message.finish ? undefined : handle.compactError?.() !== undefined,
              })
            }
            // kilocode_change end
          }
          // kilocode_change start — break out so a newer queued prompt can take over
          // instead of starting another LLM step for the now-superseded turn. The
          // current handle.process has fully drained (tokens + inline tool calls) by
          // the time we get here, so nothing is cut off. The close reason is
          // "superseded", not "interrupted": this is a deliberate queue handoff,
          // not a premature stop, so clients must not flash an interruption warning.
          if (KiloSessionPromptQueue.hasFollowup(sessionID)) {
            closeReasons.set(sessionID, "superseded")
            // kilocode_change - record which turn handed off so a goal loop that
            // owns it can continue after the queued prompt instead of pausing.
            // Only record while a goal is active, so plain sessions never
            // accumulate markers.
            const handoff = KiloSessionPromptQueue.active(sessionID)
            if (handoff && GoalState.active(sessionID)) KiloSessionPromptQueue.markSuperseded(sessionID, handoff)
            return "break" as const
          }
          // kilocode_change end
          // kilocode_change start - guard against providers that end the stream
          // without a terminal stop_reason (e.g. an Anthropic-style message_delta
          // with stop_reason: null followed immediately by message_stop). Without
          // a finishReason, the loop-exit check at the top of the next iteration
          // sees a falsy `finish` (loaded from storage via filterCompactedEffect)
          // and keeps stepping forever. Default to "unknown" and persist so the
          // regular break condition fires when there are no tool calls. Skipped
          // for the compact path so guardCompactionAttempt can still fill in
          // "error" on exhaustion. Tool-call turns already get "tool-calls" from
          // the AI SDK; even without it, !hasToolCalls keeps the break gated.
          if (result !== "compact" && !handle.message.finish) {
            handle.message.finish = "unknown"
            yield* sessions.updateMessage(handle.message)
          }
          // kilocode_change end
          return "continue" as const
        }).pipe(
          Effect.ensuring(instruction.clear(handle.message.id)),
          Effect.onInterrupt(() => finalize),
        )
        if (outcome === "break") break
        continue
      }

      yield* compaction.prune({ sessionID, reason: "normal" }).pipe(Effect.ignore, Effect.forkIn(scope))
      // kilocode_change - Kilo defers session titles; see kilocode/session/title.ts
      yield* KiloSessionTitle.deferred({ sessionID, scope, sessions, database, generate: title }).pipe(Effect.ignore)
      return yield* lastAssistant(sessionID)
    })

    // kilocode_change start
    const loop: (
      input: LoopInput,
      prior?: KiloSessionControl.Ticket,
      resume?: boolean,
    ) => Effect.Effect<MessageV2.WithParts, NotFoundError | AccountContextError> = Effect.fn("SessionPrompt.loop")(
      function* (input: LoopInput, prior?: KiloSessionControl.Ticket, resume = true) {
        // Capture cancellation before admission without unpausing a denied session.
        const before = prior ?? (yield* checkpoint(input.sessionID))
        const rev = OptionalTelemetry.revision()
        const binding = yield* sessions.admit(input.sessionID)
        if (!before.current()) return yield* lastAssistant(input.sessionID)
        const ticket = resume ? yield* control.begin(input.sessionID, true, before) : before
        if (!ticket.running()) return yield* lastAssistant(input.sessionID)
        const session = yield* sessions.get(input.sessionID)
        if (!input.resume) {
          yield* KiloSessionPrompt.recoverDanglingAssistant({ sessionID: input.sessionID, status, sessions })
          yield* KiloSessionPrompt.recoverProviderFinishError({ sessionID: input.sessionID, status, sessions })
          yield* KiloSessionPrompt.recoverFailedAssistant({ sessionID: input.sessionID, status, sessions })
        }
        if (!ticket.running()) return yield* lastAssistant(input.sessionID)
        const permit = yield* sessions.telemetry(input.sessionID, binding, rev)
        if (!ticket.running()) return yield* lastAssistant(input.sessionID)
        yield* KiloSession.publishTurnOpen({ sessionID: input.sessionID })
        return yield* Effect.onExit(
          state.ensureRunning(
            input.sessionID,
            lastAssistant(input.sessionID).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (!closeReasons.has(input.sessionID)) closeReasons.set(input.sessionID, "interrupted")
                }),
              ),
              Effect.orDie,
            ),
            runLoop(input).pipe(
              Effect.catchTag("NotFoundError", Effect.die),
              Effect.provideService(Current, binding),
              Effect.provideService(OptionalTelemetry.Scope, permit),
            ),
            ticket.running,
          ),
          Effect.fnUntraced(function* (exit) {
            yield* KiloSession.publishTurnClose({
              sessionID: input.sessionID,
              parentID: session.parentID,
              reason: KiloSessionPrompt.resolveCloseReason({
                sessionID: input.sessionID,
                closeReasons,
                exit,
              }),
            })
          }),
        )
      },
    )
    // kilocode_change end

    const shell = Effect.fn("SessionPrompt.shell")(function* (input: ShellInput) {
      // kilocode_change start
      const ticket = yield* checkpoint(input.sessionID)
      const rev = OptionalTelemetry.revision()
      const binding = yield* sessions.admit(input.sessionID)
      const permit = yield* sessions.telemetry(input.sessionID, binding, rev)
      if (!ticket.current()) return yield* Effect.interrupt
      // kilocode_change end
      const ready = yield* Latch.make()
      return yield* state.startShell(
        input.sessionID,
        lastAssistant(input.sessionID, Effect.interrupt).pipe(Effect.orDie), // kilocode_change - cancellation before the first shell message has no fallback
        shellImpl(input, ready, ticket).pipe(Effect.provideService(OptionalTelemetry.Scope, permit)), // kilocode_change
        ready,
      )
    })

    // kilocode_change start - resume command handler
    const isResumeCommand = (name: string): SessionResume.Format | undefined => {
      if (name === "resume-claude") return "claude"
      if (name === "resume-codex") return "codex"
      return undefined
    }

    const handleResume = Effect.fn("SessionPrompt.handleResume")(function* (input: {
      cmdInput: CommandInput
      format: SessionResume.Format
      ticket: KiloSessionControl.Ticket
    }) {
      const ctx = yield* InstanceState.context
      yield* sessions.get(input.cmdInput.sessionID).pipe(Effect.orDie)
      // kilocode_change start - test-only resume roots via Context.Service
      const opt = yield* Effect.serviceOption(SessionResume.ResumeRoots)
      const roots = Option.getOrUndefined(opt) ?? {}
      // kilocode_change end

      // Reject nonempty sessions
      const msgs = yield* sessions.messages({ sessionID: input.cmdInput.sessionID }).pipe(Effect.orDie)
      if (msgs.length > 0) {
        const error = new NamedError.Unknown({
          message: "Start a new Kilo session, then run the resume command again.",
        })
        yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
        return yield* Effect.fail(error)
      }

      // Resolve agent
      const agentName = input.cmdInput.agent
      const agent = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
        return yield* Effect.fail(error)
      }
      // Resolve model
      const model = yield* Effect.gen(function* () {
        if (input.cmdInput.model) return Provider.parseModel(input.cmdInput.model)
        if (agent.model) return agent.model
        return yield* currentModel(input.cmdInput.sessionID)
      })
      yield* getModel(model.providerID, model.modelID, input.cmdInput.sessionID)

      const trimmed = input.cmdInput.arguments.trim()
      let uuid: string

      if (trimmed.length === 0) {
        // Show question picker: discover sessions of the requested format only
        const cwd = ctx.directory
        let claudeFiles: string[] = []
        if (input.format === "claude") {
          try {
            claudeFiles = SessionResume.discoverClaude({ cwd, ...roots })
          } catch (cause) {
            const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined
            if (code !== "ENOENT") {
              const error = new NamedError.Unknown({ message: "Unreadable Claude transcript directory" })
              yield* events.publish(Session.Event.Error, {
                sessionID: input.cmdInput.sessionID,
                error: error.toObject(),
              })
              return yield* Effect.fail(error)
            }
          }
        }
        const codexExit =
          input.format === "codex"
            ? yield* Effect.exit(Effect.promise(() => SessionResume.discoverCodex({ cwd, ...roots })))
            : undefined
        const codexFiles = codexExit && Exit.isSuccess(codexExit) ? codexExit.value : []

        type Entry = { id: string; format: SessionResume.Format; mtime?: number }
        const entries: Entry[] = []
        for (const f of claudeFiles) {
          const id = path.basename(f, ".jsonl")
          let mtime: number | undefined
          try {
            mtime = fs.statSync(f).mtimeMs
          } catch {
            mtime = undefined
          }
          entries.push({ id, format: "claude", mtime })
        }
        for (const f of codexFiles) {
          const base = path.basename(f, ".jsonl")
          // Derive UUID from final -<uuid> segment: rollout-YYYY-MM-DDTHH-MM-SS-<uuid>
          const raw = base.slice("rollout-".length)
          const id = raw.split("-").slice(-5).join("-")
          let mtime: number | undefined
          try {
            mtime = fs.statSync(f).mtimeMs
          } catch {
            mtime = undefined
          }
          entries.push({ id, format: "codex", mtime })
        }

        if (entries.length === 0) {
          const error = new NamedError.Unknown({
            message:
              "No session transcripts found in the current directory. Use /resume-claude <uuid> or /resume-codex <uuid> with an explicit UUID.",
          })
          yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
          return yield* Effect.fail(error)
        }

        // Limit and format labels: UUID only, ISO mtime as description
        const display = entries.slice(0, 10)
        const options = display.map((e) => {
          const timeLabel = e.mtime ? new Date(e.mtime).toISOString() : "unknown time"
          return {
            label: e.id,
            description: timeLabel,
          }
        })

        const answers = yield* question.ask({
          sessionID: input.cmdInput.sessionID,
          questions: [
            {
              question: `Which recent ${input.format === "claude" ? "Claude Code" : "Codex"} session do you want to resume?`,
              header: "Resume session",
              options,
              multiple: false,
              custom: false,
            },
          ],
          blocking: true,
        })
        const pickerAnswer = answers[0]?.[0]
        if (pickerAnswer === undefined || pickerAnswer === "") {
          return yield* Effect.fail(new NamedError.Unknown({ message: "No session selected." }))
        }
        const pickerIdx = options.findIndex((o) => o.label === pickerAnswer)
        if (pickerIdx < 0 || pickerIdx >= display.length) {
          const error = new NamedError.Unknown({
            message: `Invalid selection: "${pickerAnswer}"`,
          })
          yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
          return yield* Effect.fail(error)
        }
        uuid = display[pickerIdx].id
      } else {
        uuid = trimmed
      }

      // Validate UUID
      if (!SessionResume.isUUID(uuid)) {
        const error = new NamedError.Unknown({
          message: `Invalid UUID: ${uuid}`,
        })
        yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
        return yield* Effect.fail(error)
      }

      // Discover and parse
      const cwd = ctx.directory
      const codexExit =
        input.format === "codex"
          ? yield* Effect.exit(Effect.promise(() => SessionResume.discoverCodex({ cwd, id: uuid, ...roots })))
          : undefined
      let file: string | undefined
      if (input.format === "claude") {
        try {
          file = SessionResume.discoverClaude({ cwd, id: uuid, ...roots })[0]
        } catch (cause) {
          if (cause instanceof SessionResume.ParseError) {
            const error = new NamedError.Unknown({ message: cause.message })
            yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
            return yield* Effect.fail(error)
          }
          const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined
          if (code !== "ENOENT") {
            const error = new NamedError.Unknown({ message: `Unreadable Claude transcript: ${uuid}` })
            yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
            return yield* Effect.fail(error)
          }
        }
      } else {
        file = codexExit && Exit.isSuccess(codexExit) ? codexExit.value[0] : undefined
      }

      if (!file) {
        const error = new NamedError.Unknown({
          message: `No ${input.format === "claude" ? "Claude Code" : "OpenAI Codex"} session found with UUID: ${uuid}`,
        })
        yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
        return yield* Effect.fail(error)
      }

      const parseExit = yield* Effect.exit(
        Effect.tryPromise({
          try: () => SessionResume.parse(file),
          catch: (err) => {
            const msg = err instanceof Error ? err.message : String(err)
            return new NamedError.Unknown({ message: `Failed to parse session transcript: ${msg}` })
          },
        }),
      )

      if (Exit.isFailure(parseExit)) {
        const err = Cause.squash(parseExit.cause)
        if (err instanceof NamedError.Unknown) {
          yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: err.toObject() })
        }
        return yield* Effect.failCause(parseExit.cause)
      }

      const transcript = parseExit.value

      // Reject transcripts without a real user
      const hasRealUser = transcript.steps.some(
        (s) => s.role === "user" && s.parts.some((p) => p.type === "text" && p.text.trim().length > 0),
      )
      if (!hasRealUser) {
        const error = new NamedError.Unknown({
          message: "The transcript contains no user messages. Nothing was imported.",
        })
        yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: error.toObject() })
        return yield* Effect.fail(error)
      }

      // kilocode_change start - delegate map + write to the shared import path
      // Map + write the transcript through the shared import path so the slash
      // command and the HTTP endpoint stay in lockstep. Surface structural
      // failures (assistant-first, empty result) as session error events.
      yield* sessions.admit(input.cmdInput.sessionID)
      if (!input.ticket.current()) return yield* Effect.interrupt
      const writeExit = yield* Effect.exit(
        SessionResumeImport.write({
          sessionID: input.cmdInput.sessionID,
          transcript,
          agent: agent.name,
          providerID: model.providerID,
          modelID: model.modelID,
          directory: ctx.directory,
          worktree: ctx.worktree,
        }).pipe(Effect.provideService(Session.Service, sessions)),
      )
      if (Exit.isFailure(writeExit)) {
        const err = Cause.squash(writeExit.cause)
        if (err instanceof NamedError.Unknown) {
          yield* events.publish(Session.Event.Error, { sessionID: input.cmdInput.sessionID, error: err.toObject() })
        }
        return yield* Effect.failCause(writeExit.cause)
      }
      const last = writeExit.value.last
      // kilocode_change end

      yield* events.publish(Command.Event.Executed, {
        name: input.cmdInput.command,
        sessionID: input.cmdInput.sessionID,
        arguments: input.cmdInput.arguments,
        messageID: last.info.id,
      })

      return last
    })
    // kilocode_change end

    const command = Effect.fn("SessionPrompt.command")(function* (input: CommandInput) {
      // kilocode_change start
      const ticket = yield* checkpoint(input.sessionID)
      yield* sessions.admit(input.sessionID)
      if (!ticket.current()) return yield* Effect.interrupt
      if (input.command === "goal") return yield* goals.command(input)
      // kilocode_change end
      yield* Effect.logInfo("command", {
        "session.id": input.sessionID,
        command: input.command,
        agent: input.agent,
      })
      const cmd = yield* commands.get(input.command)
      if (!cmd) {
        const available = (yield* commands.list()).map((c) => c.name)
        available.push(...BUILTIN_COMMANDS) // kilocode_change - surface built-in session commands in error hint
        available.sort() // kilocode_change - alphabetical for stable, easy-to-scan output
        const hint = available.length ? ` Available commands: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Command not found: "${input.command}".${hint}` })
        // kilocode_change start
        yield* events.publish(
          Session.Event.Error,
          { sessionID: input.sessionID, error: error.toObject() },
          { metadata: { phase: "admission" } },
        )
        // kilocode_change end
        throw error
      }
      // kilocode_change start
      if (!ticket.current()) return yield* Effect.interrupt
      yield* goals.pause(input.sessionID)
      // kilocode_change end
      const agentName = cmd.agent ?? input.agent
      // kilocode_change start - resume commands import external transcripts
      const fmt = isResumeCommand(input.command)
      if (fmt) {
        return yield* handleResume({ cmdInput: input, format: fmt, ticket })
      }
      // kilocode_change end
      const raw = input.arguments.match(argsRegex) ?? []
      const args = raw.map((arg) => arg.replace(quoteTrimRegex, ""))
      const templateCommand = yield* Effect.promise(async () => cmd.template)

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      const withArgs = templateCommand.replaceAll(placeholderRegex, (_, index) => {
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      let template = withArgs.replaceAll("$ARGUMENTS", input.arguments)

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && input.arguments.trim()) {
        template = template + "\n\n" + input.arguments
      }

      const shellMatches = cmd.source === "mcp" ? [] : ConfigMarkdown.shell(template) // kilocode_change - MCP prompt text is not a local shell template
      // kilocode_change start - skill templates run !`cmd`` only when trusted and the kill-switch is off,
      // mirroring the skill tool's gate (the slash-command path is user-initiated, so it is not prompted).
      const skillTemplate = cmd.source === "skill"
      const skillShellBlocked = skillTemplate && (cmd.trusted !== true || flags.disableSkillShell)
      if (shellMatches.length > 0 && skillShellBlocked) {
        const note = cmd.trusted !== true ? SKILL_SHELL_UNTRUSTED : SKILL_SHELL_DISABLED
        template = template.replace(bashRegex, () => note)
      } else if (shellMatches.length > 0) {
        // kilocode_change end
        const cfg = yield* config.get()
        const sh = Shell.preferred(cfg.shell)
        // kilocode_change start
        yield* sessions.admit(input.sessionID)
        if (!ticket.current()) return yield* Effect.interrupt
        const results = yield* CommandTimeout.texts(
          shellMatches.map(([, cmd]) => cmd),
          sh,
        ).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
        // kilocode_change end
        let index = 0
        template = template.replace(bashRegex, () => results[index++])
      }
      template = template.trim()

      const taskModel = yield* Effect.gen(function* () {
        if (cmd.model) return Provider.parseModel(cmd.model)
        if (cmd.agent) {
          const cmdAgent = yield* agents.get(cmd.agent)
          if (cmdAgent?.model) return cmdAgent.model
        }
        if (input.model) return Provider.parseModel(input.model)
        return yield* currentModel(input.sessionID)
      })

      const task = yield* getModel(taskModel.providerID, taskModel.modelID, input.sessionID) // kilocode_change

      const agent = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      // kilocode_change start
      const variant = KiloWorkflowVariant.resolve({
        command: cmd,
        agent,
        model: taskModel,
        selected: task,
        input: input.variant,
      })
      // kilocode_change end

      const templateParts = yield* resolvePromptParts(template)
      // kilocode_change start - mark review commands for completion telemetry and label the expanded template for clients
      KiloSessionProcessor.markReviewTelemetry(templateParts, input.command)
      KiloSessionProcessor.markCommand(templateParts, input.command, input.arguments)
      // kilocode_change end
      const inputFiles = new Set(
        input.parts?.filter((part) => new URL(part.url).protocol === "file:").map((part) => fileURLToPath(part.url)),
      )
      const uniqueTemplateParts = templateParts.filter(
        (part) => part.type !== "file" || !inputFiles.has(fileURLToPath(part.url)),
      )
      const isSubtask = (agent.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
      const parts = isSubtask
        ? [
            {
              type: "subtask" as const,
              agent: agent.name,
              description: cmd.description ?? "",
              command: input.command,
              model: { providerID: taskModel.providerID, modelID: taskModel.modelID },
              variant, // kilocode_change
              prompt: templateParts.find((y) => y.type === "text")?.text ?? "",
            },
          ]
        : [...uniqueTemplateParts, ...(input.parts ?? [])]

      const userAgent = isSubtask ? (input.agent ?? (yield* agents.defaultInfo()).name) : agent.name
      const userModel = isSubtask
        ? input.model
          ? Provider.parseModel(input.model)
          : yield* currentModel(input.sessionID)
        : taskModel

      yield* plugin.trigger(
        "command.execute.before",
        { command: input.command, sessionID: input.sessionID, arguments: input.arguments },
        { parts },
      )

      const result = yield* prompt(
        {
          sessionID: input.sessionID,
          messageID: input.messageID,
          model: userModel,
          agent: userAgent,
          parts,
          variant: isSubtask ? input.variant : variant, // kilocode_change
          snapshotInitialization: input.snapshotInitialization, // kilocode_change
        },
        ticket,
        true, // kilocode_change - commands resume only after the nested prompt passes admission
      ) // kilocode_change
      yield* events.publish(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })
      return result
    })

    return Service.of({
      cancel,
      checkpoint, // kilocode_change
      paused: (id) => control.paused(id), // kilocode_change - wakeup resume reads it before forking a turn
      prompt,
      loop: (input, prior) => loop(input, prior).pipe(Effect.catchTag("NotFoundError", Effect.die)), // kilocode_change
      shell,
      command,
      resolvePromptParts,
    })
  }),
)

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() => AppNodeBuilder.build(node)) // kilocode_change - build from the LayerNode graph

const ModelRef = Schema.Struct({
  providerID: ProviderV2.ID,
  modelID: ModelV2.ID,
})

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(ModelRef),
  agent: Schema.optional(Schema.String),
  noReply: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "@deprecated tools and permissions have been merged, you can set permissions on the session itself now",
  }),
  format: Schema.optional(SessionV1.Format),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  // kilocode_change start - managed product slow-snapshot policy
  snapshotInitialization: Schema.optional(Schema.Literal("wait")).annotate({
    description: "Wait silently if snapshot initialization is slow instead of asking the user.",
  }),
  // kilocode_change end
  // kilocode_change start - reuse shared editor context schema
  editorContext: Schema.optional(MessageV2.EditorContext),
  // kilocode_change end
  parts: Schema.Array(
    Schema.Union([
      SessionV1.TextPartInput,
      SessionV1.FilePartInput,
      SessionV1.AgentPartInput,
      SessionV1.SubtaskPartInput,
    ]).annotate({ discriminator: "type" }),
  ),
}).pipe(withStatics((s) => ({ zod: zod(s) })))
// kilocode_change start - retain precise prompt input types for Kilo callers
// `z.discriminatedUnion` erases the discriminated members' shapes back to
// `{}` when walked from the generic `z.ZodType` input. Restore the precise
// `parts` type from the exported Schema input types so callers see a proper
// tagged union.
type PartInputUnion =
  | MessageV2.TextPartInput
  | MessageV2.FilePartInput
  | MessageV2.AgentPartInput
  | MessageV2.SubtaskPartInput
export type PromptInput = Omit<Schema.Schema.Type<typeof PromptInput>, "parts" | "editorContext"> & {
  parts: PartInputUnion[]
  editorContext?: MessageV2.EditorContext
}
// kilocode_change end

export class LoopInput extends Schema.Class<LoopInput>("SessionPrompt.LoopInput")({
  sessionID: SessionID,
  resume: Schema.optional(MessageID), // kilocode_change
  snapshotInitialization: Schema.optional(Schema.Literal("wait")), // kilocode_change
}) {
  static readonly zod = zod(this)
}

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(ModelRef),
  command: Schema.String,
})
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  // kilocode_change start - managed product slow-snapshot policy
  snapshotInitialization: Schema.optional(Schema.Literal("wait")).annotate({
    description: "Wait silently if snapshot initialization is slow instead of asking the user.",
  }),
  // kilocode_change end
  // Inlined (no identifier annotation) to keep the original SDK output — the
  // PromptInput call site below references FilePartInput by ref via the
  // Schema export in message-v2.ts.
  parts: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          id: Schema.optional(PartID),
          type: Schema.Literal("file"),
          mime: Schema.String,
          filename: Schema.optional(Schema.String),
          url: Schema.String,
          source: Schema.optional(SessionV1.FilePartSource),
        }),
      ]).annotate({ discriminator: "type" }),
    ),
  ),
})
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

/** @internal Exported for testing */
export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  // Remove $schema property if present (not needed for tool input)
  const { $schema: _, ...toolSchema } = input.schema

  return tool({
    description: STRUCTURED_OUTPUT_DESCRIPTION,
    inputSchema: jsonSchema(toolSchema as JSONSchema7),
    async execute(args) {
      // AI SDK validates args against inputSchema before calling execute()
      input.onSuccess(args)
      return {
        output: "Structured output captured successfully.",
        title: "Structured Output",
        metadata: { valid: true },
      }
    },
    toModelOutput({ output }) {
      return {
        type: "text",
        value: output.output,
      }
    },
  })
}
const bashRegex = /!`([^`]+)`/g
// Match [Image N] as single token, quoted strings, or non-space sequences
const argsRegex = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const placeholderRegex = /\$(\d+)/g
const quoteTrimRegex = /^["']|["']$/g

const repositoryCacheNode = RepositoryCache.node // kilocode_change

export const node = LayerNode.make({
  service: Service,
  layer,
  deps: [
    SessionStatus.node,
    Session.node,
    Agent.node,
    Provider.node,
    SessionProcessor.node,
    SessionCompaction.node,
    Plugin.node,
    Command.node,
    Config.node,
    Permission.node,
    FSUtil.node,
    MCP.node,
    LSP.node,
    ToolRegistry.node,
    Truncate.node,
    Image.node,
    CrossSpawnSpawner.node,
    Instruction.node,
    SessionRunState.node,
    SessionDrain.node, // kilocode_change
    SessionRevert.node,
    SessionSummary.node,
    SystemPrompt.node,
    LLM.node,
    EventV2Bridge.node,
    RuntimeFlags.node,
    Database.node,
    Question.node, // kilocode_change
    repositoryCacheNode, // kilocode_change
  ],
})

export * as SessionPrompt from "./prompt"

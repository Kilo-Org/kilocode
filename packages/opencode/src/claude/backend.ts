// kilocode_change start - Claude Agent SDK backend
// Runs one Kilo session turn through the Claude Code harness and mirrors its
// stream into Kilo messages and parts, so every client renders it natively.
import type { Agent } from "@/agent/agent"
import type { AskInput as PermissionAskInput, AskOutcome } from "@/permission"
import type { Interface as QuestionInterface } from "@/question"
import { MessageID, PartID } from "@/session/schema"
import type { SessionID } from "@/session/schema"
import type { Session } from "@/session/session"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Effect, Exit, Fiber, Queue } from "effect"

export const PROVIDER_ID = "claude-code"

type SessionService = {
  updateMessage: (message: SessionV1.Info) => Effect.Effect<SessionV1.Info>
  updatePart: (part: SessionV1.Part) => Effect.Effect<SessionV1.Part>
  setMetadata: (input: { sessionID: SessionID; metadata: Record<string, unknown> }) => Effect.Effect<void>
}

type PermissionService = { ask: (input: PermissionAskInput) => Effect.Effect<AskOutcome, unknown> }
type QuestionService = Pick<QuestionInterface, "ask">

export interface Input {
  session: Session.Info
  user: SessionV1.User
  prompt: string
  agent: Agent.Info
  cwd: string
  root: string
  sessions: SessionService
  permission: PermissionService
  questions: QuestionService
}

type Decision = { behavior: "allow"; updatedInput: Record<string, unknown> } | { behavior: "deny"; message: string }
type AskPermission = { permission: string; patterns: string[]; metadata: Record<string, unknown>; always: string[] }
type AskQuestion = Parameters<QuestionService["ask"]>[0]

type Op =
  | { kind: "message"; message: SessionV1.Info }
  | { kind: "part"; part: SessionV1.Part }
  | { kind: "metadata"; metadata: Record<string, unknown> }
  | { kind: "permission"; input: PermissionAskInput; resolve: (decision: Decision) => void }
  | { kind: "question"; input: AskQuestion; resolve: (result: Decision) => void }
  | { kind: "done" }

const runs = new Map<string, AbortController>()

export function abort(sessionID: string): void {
  runs.get(sessionID)?.abort()
}

const TOOLS: Record<string, string> = {
  bash: "bash",
  shell: "bash",
  read: "read",
  write: "write",
  edit: "edit",
  multiedit: "edit",
  notebookedit: "edit",
  glob: "glob",
  grep: "grep",
  ls: "list",
  webfetch: "webfetch",
  websearch: "websearch",
  task: "task",
  agent: "task",
  todowrite: "todowrite",
  exitplanmode: "plan_exit",
}

const toolName = (name: string) => TOOLS[name.toLowerCase()] ?? name
const permissionName = (name: string) => (toolName(name) === "write" ? "edit" : toolName(name))

function title(name: string, input: Record<string, unknown>): string {
  const tool = toolName(name)
  if (tool === "bash") return String(input.command ?? "bash").slice(0, 120)
  if (tool === "read" || tool === "edit" || tool === "write") {
    return String(input.filePath ?? input.file_path ?? input.path ?? tool).slice(0, 120)
  }
  if (tool === "grep" || tool === "glob") return String(input.pattern ?? tool).slice(0, 120)
  return tool
}

function metadata(name: string, input: Record<string, unknown>): Record<string, unknown> {
  const tool = toolName(name)
  if (tool === "bash") return { command: String(input.command ?? "") }
  if (tool === "read" || tool === "edit" || tool === "write") {
    const file = input.filePath ?? input.file_path ?? input.path
    return typeof file === "string" ? { filePath: file } : {}
  }
  return {}
}

function usage(usage: {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}): SessionV1.Assistant["tokens"] {
  return {
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    reasoning: 0,
    cache: { read: usage.cache_read_input_tokens ?? 0, write: usage.cache_creation_input_tokens ?? 0 },
  }
}

export function run(input: Input): Effect.Effect<void> {
  return Effect.gen(function* () {
    const { session, user, agent, sessions, permission, questions } = input
    if (!input.prompt.trim()) return

    const queue = yield* Queue.unbounded<Op>()
    const previous =
      typeof session.metadata?.["claudeSessionID"] === "string" ? String(session.metadata["claudeSessionID"]) : undefined

    const assistant: SessionV1.Assistant = {
      id: MessageID.ascending(),
      sessionID: session.id,
      role: "assistant",
      parentID: user.id,
      time: { created: Date.now() },
      modelID: user.model.modelID,
      providerID: ProviderV2.ID.make(PROVIDER_ID),
      mode: agent.name,
      agent: agent.name,
      path: { cwd: input.cwd, root: input.root },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }

    const consumer = Effect.gen(function* () {
      while (true) {
        const op = yield* Queue.take(queue)
        if (op.kind === "done") return
        if (op.kind === "message") {
          yield* sessions.updateMessage(op.message)
          continue
        }
        if (op.kind === "part") {
          yield* sessions.updatePart(op.part)
          continue
        }
        if (op.kind === "metadata") {
          yield* sessions.setMetadata({ sessionID: session.id, metadata: op.metadata })
          continue
        }
        if (op.kind === "permission") {
          const outcome = yield* permission.ask(op.input).pipe(Effect.exit)
          const updated = (op.input.metadata?.["input"] as Record<string, unknown> | undefined) ?? {}
          op.resolve(
            Exit.isSuccess(outcome)
              ? { behavior: "allow", updatedInput: updated }
              : { behavior: "deny", message: "Rejected by the user" },
          )
          continue
        }
        const outcome = yield* questions.ask(op.input).pipe(Effect.exit)
        if (Exit.isFailure(outcome)) {
          op.resolve({ behavior: "deny", message: "The user did not answer" })
          continue
        }
        const answers = outcome.value
        op.resolve({
          behavior: "allow",
          updatedInput: {
            answers: Object.fromEntries(
              op.input.questions.map((question, index) => [question.question, (answers[index] ?? []).join(", ")]),
            ),
          },
        })
      }
    })

    const fiber = yield* Effect.forkChild(consumer)

    yield* sessions.updateMessage(assistant)
    yield* sessions.updatePart({
      id: PartID.ascending(),
      sessionID: session.id,
      messageID: assistant.id,
      type: "step-start",
    })

    const controller = new AbortController()
    runs.set(session.id, controller)

    const makePermission = (request: AskPermission): PermissionAskInput => ({
      permission: request.permission,
      patterns: request.patterns,
      metadata: request.metadata,
      always: request.always,
      sessionID: session.id,
      ruleset: agent.permission,
    })

    const offer = (op: Op) => {
      Queue.offerUnsafe(queue, op)
    }
    const askPermission = (request: AskPermission) =>
      new Promise<Decision>((resolve) => offer({ kind: "permission", input: makePermission(request), resolve }))
    const askQuestion = (request: AskQuestion) =>
      new Promise<Decision>((resolve) => offer({ kind: "question", input: request, resolve }))

    const work = (async () => {
      const { query } = await import("@anthropic-ai/claude-agent-sdk")
      const parts = new Map<string, SessionV1.ToolPart>()
      const text = new Map<number, SessionV1.TextPart>()
      const think = new Map<number, SessionV1.ReasoningPart>()

      const canUseTool = async (
        name: string,
        toolInput: Record<string, unknown>,
        options: { signal: AbortSignal; decisionReason?: string },
      ): Promise<Decision> => {
        if (options.signal.aborted) return { behavior: "deny", message: "Aborted" }
        if (name === "AskUserQuestion") {
          const raw = Array.isArray(toolInput.questions) ? toolInput.questions : []
          const list = raw.map((item) => {
            const entry = item as Record<string, unknown>
            return {
              question: String(entry.question ?? ""),
              header: String(entry.header ?? "Question"),
              options: Array.isArray(entry.options)
                ? (entry.options as Array<Record<string, unknown>>).map((option) => ({
                    label: String(option.label ?? ""),
                    description: String(option.description ?? ""),
                  }))
                : [],
              multiple: Boolean(entry.multiSelect),
            }
          })
          const decision = await askQuestion({
            sessionID: session.id,
            questions: list,
            tool: { messageID: assistant.id, callID: "" },
          })
          if (decision.behavior === "deny") return decision
          return { behavior: "allow", updatedInput: { ...toolInput, ...decision.updatedInput } }
        }
        return askPermission({
          permission: permissionName(name),
          patterns: [title(name, toolInput)],
          metadata: { tool: name, input: toolInput, reason: options.decisionReason },
          always: [permissionName(name)],
        })
      }

      const stream = query({
        prompt: input.prompt,
        options: {
          cwd: input.cwd,
          ...(previous ? { resume: previous } : {}),
          includePartialMessages: true,
          permissionMode: "default",
          settingSources: ["user", "project", "local"],
          systemPrompt: { type: "preset", preset: "claude_code" },
          abortController: controller,
          canUseTool,
          ...(process.env.CLAUDE_BIN ? { pathToClaudeCodeExecutable: process.env.CLAUDE_BIN } : {}),
        },
      })

      for await (const message of stream) {
        if (controller.signal.aborted) break
        if (message.type === "system" && message.subtype === "init") {
          if (message.session_id && message.session_id !== previous) {
            offer({ kind: "metadata", metadata: { ...(session.metadata ?? {}), claudeSessionID: message.session_id } })
          }
          continue
        }
        if (message.type === "stream_event") {
          const event = message.event
          if (message.parent_tool_use_id) continue
          if (event.type === "content_block_start") {
            if (event.content_block.type === "text") {
              const part: SessionV1.TextPart = {
                id: PartID.ascending(),
                sessionID: session.id,
                messageID: assistant.id,
                type: "text",
                text: "",
                time: { start: Date.now() },
              }
              text.set(event.index, part)
              offer({ kind: "part", part })
            } else if (event.content_block.type === "thinking") {
              const part: SessionV1.ReasoningPart = {
                id: PartID.ascending(),
                sessionID: session.id,
                messageID: assistant.id,
                type: "reasoning",
                text: "",
                time: { start: Date.now() },
              }
              think.set(event.index, part)
              offer({ kind: "part", part })
            }
            continue
          }
          if (event.type === "content_block_delta") {
            const delta = event.delta
            if (delta.type === "text_delta") {
              const part = text.get(event.index)
              if (part) {
                part.text += delta.text
                offer({ kind: "part", part })
              }
            } else if (delta.type === "thinking_delta") {
              const part = think.get(event.index)
              if (part) {
                part.text += delta.thinking
                offer({ kind: "part", part })
              }
            }
            continue
          }
          if (event.type === "content_block_stop") {
            const t = text.get(event.index)
            if (t) {
              t.time = { start: t.time?.start ?? Date.now(), end: Date.now() }
              offer({ kind: "part", part: t })
              text.delete(event.index)
            }
            const r = think.get(event.index)
            if (r) {
              r.time = { start: r.time?.start ?? Date.now(), end: Date.now() }
              offer({ kind: "part", part: r })
              think.delete(event.index)
            }
          }
          continue
        }
        if (message.type === "assistant") {
          if (message.message.usage && !message.parent_tool_use_id) {
            assistant.tokens = usage(message.message.usage)
            offer({ kind: "message", message: { ...assistant, tokens: assistant.tokens } })
          }
          for (const block of message.message.content) {
            if (block.type !== "tool_use") continue
            const args = block.input as Record<string, unknown>
            const part: SessionV1.ToolPart = {
              id: PartID.ascending(),
              sessionID: session.id,
              messageID: assistant.id,
              type: "tool",
              callID: block.id,
              tool: toolName(block.name),
              state: {
                status: "running",
                input: args,
                title: title(block.name, args),
                metadata: metadata(block.name, args),
                time: { start: Date.now() },
              },
            }
            parts.set(block.id, part)
            offer({ kind: "part", part })
          }
          continue
        }
        if (message.type === "user" && Array.isArray(message.message.content)) {
          for (const block of message.message.content) {
            if (block.type !== "tool_result") continue
            const part = parts.get(block.tool_use_id)
            if (!part || part.state.status !== "running") continue
            const output = Array.isArray(block.content)
              ? block.content.map((item) => ("text" in item ? String(item.text ?? "") : "")).join("\n")
              : String(block.content ?? "")
            const start = part.state.time.start
            part.state = block.is_error
              ? { status: "error", input: part.state.input, error: output.slice(0, 20_000), time: { start, end: Date.now() } }
              : {
                  status: "completed",
                  input: part.state.input,
                  output: output.slice(0, 50_000),
                  title: part.state.title ?? part.tool,
                  metadata: part.state.metadata ?? {},
                  time: { start, end: Date.now() },
                }
            offer({ kind: "part", part })
          }
          continue
        }
        if (message.type === "result") {
          if (typeof message.total_cost_usd === "number") assistant.cost = message.total_cost_usd
          if (message.is_error) {
            assistant.error = {
              name: "UnknownError",
              data: { message: `Claude Code: ${message.subtype ?? "error"}` },
            }
          }
        }
      }
    })().catch((reason: unknown) => {
      assistant.error = {
        name: "UnknownError",
        data: { message: reason instanceof Error ? reason.message : String(reason) },
      }
    })

    yield* Effect.promise(() => work).pipe(
      Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
      Effect.ensuring(
        Effect.sync(() => {
          runs.delete(session.id)
          Queue.offerUnsafe(queue, { kind: "done" })
        }),
      ),
    )

    assistant.time.completed = Date.now()
    if (controller.signal.aborted && !assistant.error) {
      assistant.error = { name: "MessageAbortedError", data: { message: "Stopped" } }
    }
    yield* sessions.updatePart({
      id: PartID.ascending(),
      sessionID: session.id,
      messageID: assistant.id,
      type: "step-finish",
      reason: controller.signal.aborted ? "aborted" : "stop",
      cost: assistant.cost ?? 0,
      tokens: assistant.tokens,
      model: { providerID: assistant.providerID, modelID: assistant.modelID },
      time: {
        start: assistant.time.created,
        end: assistant.time.completed,
        elapsed: assistant.time.completed - assistant.time.created,
      },
    })
    yield* sessions.updateMessage(assistant)

    yield* Fiber.join(fiber).pipe(Effect.catchCause(() => Effect.void))
  })
}
// kilocode_change end

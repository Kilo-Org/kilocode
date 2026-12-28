import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { expect } from "bun:test"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Git } from "@/git"
import type { HostedAccount } from "@/kilocode/account/serve"
import type { Interface as AgentClient } from "@/kilocode/cloud/client"
import { CloudCommands } from "@/kilocode/cloud/commands"
import {
  type AgentSendRequest,
  type AgentStartRequest,
  type GetHostedTurnResultInput,
  type MessageResult,
} from "@/kilocode/cloud/contracts"
import { CloudError, ambiguousAdmissionError } from "@/kilocode/cloud/errors"
import { createMessageId } from "@/kilocode/cloud/message-id"
import { Identifier } from "@/id/id"
import { Effect, Layer } from "effect"
import { TestInstance } from "../../fixture/fixture"
import { testEffect } from "../../lib/effect"

const SESSION = "agent_12345678-1234-1234-1234-123456789abc"
const WEB_SESSION = Identifier.descending("session")
const MESSAGE = createMessageId()
const ORG = "11111111-1111-4111-8111-111111111111"
const MODELS = new Set(["anthropic/command-model"])

const account: HostedAccount = {
  userID: "user-1",
  ingestOwner: "owner-1",
  signal: new AbortController().signal,
  check() {},
  hold: () => () => {},
  credential: async (scope) => `hosted.${scope}`,
}

const load = async () => account

const it = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(Agent.node), AppNodeBuilder.build(Config.node), AppNodeBuilder.build(Git.node)),
)

const run = Effect.fn("CloudCommandTest.git")(function* (cwd: string, ...args: string[]) {
  const git = yield* Git.Service
  const result = yield* git.run(args, { cwd })
  if (result.exitCode === 0) return
  yield* Effect.die(new Error(result.stderr.toString("utf8")))
})

function unused(method: string) {
  return Effect.fail(new CloudError(`unused ${method}`))
}

function client(overrides: Partial<AgentClient>): CloudCommands.ClientFactory {
  return () => ({
    start: () => unused("start"),
    send: () => unused("send"),
    getHostedTurnResult: () => unused("getHostedTurnResult"),
    ...overrides,
  })
}

const env = { KILO_CLI_UTS_ENVIRONMENT: "development", CLOUD_AGENT_NEXT_BASE_URL: "http://127.0.0.1:9" }

const defaults = { models: async () => MODELS }

it.instance(
  "assembles the personal start request from Kilo state and the current repository",
  () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      yield* run(test.directory, "remote", "add", "origin", "git@github.com:Kilo-Org/kilocode.git")

      const requests: AgentStartRequest[] = []
      const output: string[] = []
      const response = {
        cloudAgentSessionId: SESSION,
        kiloSessionId: WEB_SESSION,
        messageId: MESSAGE,
        delivery: "queued" as const,
      }

      const result = yield* CloudCommands.start(
        { cwd: test.directory, prompt: "Inspect the current repository" },
        {
          env,
          account: load,
          defaults,
          make: client({
            start: (input) => {
              requests.push(input)
              return Effect.succeed(response)
            },
          }),
          write: (text) => output.push(text),
        },
      )

      expect(result).toEqual(response)
      expect(requests).toHaveLength(1)
      expect(requests[0]).toEqual({
        message: { prompt: "Inspect the current repository" },
        agent: { mode: "plan", model: "anthropic/command-model" },
        repository: { type: "github", repo: "Kilo-Org/kilocode" },
        options: { createdOnPlatform: "kilo-cli" },
      })
      expect(output).toEqual([JSON.stringify(response) + "\n"])
    }),
  {
    git: true,
    config: {
      default_agent: "plan",
      agent: { plan: { model: "kilo/anthropic/command-model" } },
    },
  },
)

it.instance(
  "follows the managed event feed after a successful start and keeps the admission on stream failure",
  () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const output: string[] = []
      const followed: string[] = []
      const response = {
        cloudAgentSessionId: SESSION,
        kiloSessionId: WEB_SESSION,
        messageId: MESSAGE,
        delivery: "queued" as const,
        streamUrl: "/stream?ticket=ignored",
      }

      yield* CloudCommands.start(
        { cwd: test.directory, prompt: "Inspect the repository", repo: "Kilo-Org/kilocode", stream: true },
        {
          env,
          account: load,
          defaults,
          make: client({ start: () => Effect.succeed(response) }),
          stream: (options) =>
            Effect.promise(async () => {
              followed.push(options.sessionID)
              await options.writeLine('{"event":"one"}')
            }),
          write: (text) => output.push(text),
        },
      )

      expect(followed).toEqual([WEB_SESSION])
      expect(output).toEqual([JSON.stringify({ ...response, streamUrl: undefined }) + "\n", '{"event":"one"}\n'])

      const failed: string[] = []
      yield* CloudCommands.start(
        { cwd: test.directory, prompt: "Inspect the repository", repo: "Kilo-Org/kilocode", stream: true },
        {
          env,
          account: load,
          defaults,
          make: client({ start: () => Effect.succeed(response) }),
          stream: () => Effect.fail(new CloudError("Managed event stream was refused")),
          write: (text) => failed.push(text),
        },
      )
      expect(failed).toEqual([
        JSON.stringify({ ...response, streamUrl: undefined }) + "\n",
        JSON.stringify({ streamEventType: "error", data: { message: "Managed event stream was refused" } }) + "\n",
      ])
    }),
  { git: true, config: { default_agent: "plan", agent: { plan: { model: "kilo/anthropic/command-model" } } } },
)

it.instance(
  "sends follow-ups and reads the latest turn by displayed web session ID without assistant content on status",
  () =>
    Effect.gen(function* () {
      const output: string[] = []
      const exits: number[] = []
      const sends: AgentSendRequest[] = []
      const lookups: GetHostedTurnResultInput[] = []
      const sent = {
        cloudAgentSessionId: SESSION,
        status: "started" as const,
        streamUrl: "wss://cloud-agent.example/stream",
        messageId: MESSAGE,
        delivery: "queued" as const,
      }
      const turn: MessageResult = {
        cloudAgentSessionId: SESSION,
        messageId: MESSAGE,
        status: "completed",
        createdAt: 1,
        terminalAt: 2,
        assistant: { messageId: "assistant_1", text: "done" },
      }
      const failed: MessageResult = {
        cloudAgentSessionId: SESSION,
        messageId: MESSAGE,
        status: "failed",
        createdAt: 1,
        terminalAt: 2,
        failure: { retryable: false },
      }
      const deps = {
        env,
        account: load,
        make: client({
          send: (input) => {
            sends.push(input)
            return Effect.succeed(sent)
          },
          getHostedTurnResult: (input) => {
            lookups.push(input)
            return Effect.succeed({
              cloudAgentSessionId: SESSION,
              turn: lookups.length === 1 ? turn : failed,
            })
          },
        }),
        write: (text: string) => output.push(text),
        exit: (code: number) => exits.push(code),
      }

      yield* CloudCommands.send({ sessionID: SESSION, prompt: "Continue" }, deps)
      yield* CloudCommands.status({ sessionID: WEB_SESSION }, deps)
      yield* CloudCommands.result({ sessionID: WEB_SESSION }, deps)

      expect(sends).toEqual([{ cloudAgentSessionId: SESSION, message: { prompt: "Continue" } }])
      expect(lookups).toEqual([{ sessionId: WEB_SESSION }, { sessionId: WEB_SESSION }])
      expect(output).toEqual([
        JSON.stringify({ ...sent, streamUrl: undefined }) + "\n",
        JSON.stringify({
          cloudAgentSessionId: SESSION,
          messageId: MESSAGE,
          status: "completed",
          createdAt: 1,
          terminalAt: 2,
        }) + "\n",
        JSON.stringify(failed) + "\n",
      ])
      expect(exits).toEqual([3])
    }),
  { git: true },
)

it.instance(
  "reads an exact turn when a message ID is given and reports an empty session as no turn",
  () =>
    Effect.gen(function* () {
      const output: string[] = []
      const exits: number[] = []
      const lookups: GetHostedTurnResultInput[] = []
      const turn: MessageResult = {
        cloudAgentSessionId: SESSION,
        messageId: MESSAGE,
        status: "interrupted",
        createdAt: 1,
        terminalAt: 2,
      }
      const deps = {
        env,
        account: load,
        make: client({
          getHostedTurnResult: (input) => {
            lookups.push(input)
            return Effect.succeed({
              cloudAgentSessionId: SESSION,
              turn: input.messageId === undefined ? null : turn,
            })
          },
        }),
        write: (text: string) => output.push(text),
        exit: (code: number) => exits.push(code),
      }

      yield* CloudCommands.status({ sessionID: SESSION, messageID: MESSAGE }, deps)
      yield* CloudCommands.result({ sessionID: SESSION }, deps)

      expect(lookups).toEqual([{ sessionId: SESSION, messageId: MESSAGE }, { sessionId: SESSION }])
      expect(output).toEqual([
        JSON.stringify({
          cloudAgentSessionId: SESSION,
          messageId: MESSAGE,
          status: "interrupted",
          createdAt: 1,
          terminalAt: 2,
        }) + "\n",
        JSON.stringify({ cloudAgentSessionId: SESSION, turn: null }) + "\n",
      ])
      expect(exits).toEqual([2])
    }),
  { git: true },
)

it.instance(
  "starts with the selected organization instead of falling back to the personal account",
  () =>
    Effect.gen(function* () {
      const requests: AgentStartRequest[] = []
      const response = {
        cloudAgentSessionId: SESSION,
        kiloSessionId: WEB_SESSION,
        messageId: MESSAGE,
        delivery: "queued" as const,
      }
      const result = yield* CloudCommands.start(
        {
          prompt: "Inspect the repository",
          orgID: ORG,
          repo: "Kilo-Org/kilocode",
          mode: "code",
          model: "anthropic/command-model",
        },
        {
          env,
          account: async () => ({ ...account, organizationID: ORG }),
          defaults,
          make: client({
            start: (input) => {
              requests.push(input)
              return Effect.succeed(response)
            },
          }),
        },
      )

      expect(result).toEqual(response)
      expect(requests).toHaveLength(1)
      expect(requests[0]?.options).toEqual({ createdOnPlatform: "kilo-cli", kilocodeOrganizationId: ORG })
    }),
  { git: true },
)

it.instance(
  "reports an ambiguous follow-up admission without claiming success",
  () =>
    Effect.gen(function* () {
      const output: string[] = []
      const error = yield* CloudCommands.send(
        { sessionID: SESSION, prompt: "Do not duplicate" },
        {
          env,
          account: load,
          make: client({ send: () => Effect.fail(ambiguousAdmissionError("send")) }),
          write: (text) => output.push(text),
        },
      ).pipe(Effect.flip)

      expect(error.message).toBe("Cloud Agent send outcome is unknown; do not retry automatically")
      expect(output).toEqual([])
    }),
  { git: true },
)

it.instance(
  "keeps a successful admission successful when output cannot be written",
  () =>
    Effect.gen(function* () {
      const error = yield* CloudCommands.send(
        { sessionID: SESSION, prompt: "Continue" },
        {
          env,
          account: load,
          make: client({
            send: () =>
              Effect.succeed({
                cloudAgentSessionId: SESSION,
                status: "started" as const,
                streamUrl: "wss://cloud-agent.example/stream",
                messageId: MESSAGE,
                delivery: "queued" as const,
              }),
          }),
          write: () => Promise.reject(new Error("closed output")),
        },
      ).pipe(Effect.flip)

      expect(error.message).toBe(
        "Cloud Agent send was admitted but output could not be written; do not retry automatically",
      )
    }),
  { git: true },
)

import { CliError, fail } from "@/cli/effect-cmd"
import { Effect } from "effect"
import { CloudAuth } from "./auth"
import { createClient, type Interface as AgentClient } from "./client"
import {
  CloudAgentSessionIdSchema,
  HostedSessionIdSchema,
  MessageIdSchema,
  PromptSchema,
  projectStatus,
  resultExitCode,
  type AgentResultExitCode,
  type AgentSendRequest,
  type AgentStartRequest,
  type AgentStartResponse,
  type GetHostedTurnResultInput,
  type GetHostedTurnResultOutput,
  type MessageResult,
} from "./contracts"
import { CloudDefaults } from "./defaults"
import { CloudError } from "./errors"
import type { ServiceOrigin } from "./origin"
import { CloudRepository } from "./repository"
import { streamManagedEvents, type Options as StreamOptions } from "./stream"

export namespace CloudCommands {
  export interface StartInput {
    readonly cwd?: string
    readonly prompt: string
    readonly repo?: string
    readonly repoType?: CloudRepository.RepositoryType
    readonly branch?: string
    readonly model?: string
    readonly mode?: string
    /** An explicitly selected organization is refused; it never falls back to the personal account. */
    readonly orgID?: string
    readonly stream?: boolean
  }

  export interface SendInput {
    readonly sessionID: string
    readonly prompt: string
  }

  export interface LookupInput {
    readonly sessionID: string
    /** Exact turn to read; without it the latest durably submitted turn is read. */
    readonly messageID?: string
  }

  export type ClientFactory = (options: {
    readonly origin: ServiceOrigin
    readonly auth: CloudAuth.Hosted
  }) => AgentClient

  export interface Deps {
    readonly env?: CloudAuth.Environment
    readonly account?: CloudAuth.LoadHostedAccount
    readonly make?: ClientFactory
    readonly write?: (text: string) => unknown
    readonly exit?: (code: AgentResultExitCode) => unknown
    readonly stream?: (options: StreamOptions) => Effect.Effect<void, CloudError | CloudAuth.ResolutionError>
    /** Model and mode resolution seams; tests provide the managed catalog without a sign-in. */
    readonly defaults?: CloudDefaults.Deps
  }

  export interface LookupResult {
    readonly cloudAgentSessionId: string
    readonly turn: MessageResult | null
  }

  const factory: ClientFactory = (options) => createClient(options)

  function diagnostic(error: unknown) {
    if (error instanceof CliError) return error.message
    if (error instanceof CloudError) return error.message
    if (error instanceof CloudAuth.ResolutionError) return error.message
    if (error instanceof CloudDefaults.ResolutionError) return error.message
    if (error instanceof CloudRepository.InvalidRepositoryError) return error.message
    if (error instanceof CloudRepository.InvalidBranchError) return error.message
    if (error instanceof CloudRepository.NotWorktreeError) return error.message
    if (error instanceof CloudRepository.NoRemoteError) return error.message
    if (error instanceof CloudRepository.AmbiguousRemoteError) return error.message
    if (error instanceof CloudRepository.DiscoveryError) return error.message
    return "Cloud Agent command failed"
  }

  function clean<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, CliError, R> {
    return effect.pipe(Effect.catch((error) => fail(diagnostic(error))))
  }

  function print(value: unknown, deps: Deps, admission?: "start" | "send") {
    const text = JSON.stringify(value) + "\n"
    const message = admission
      ? `Cloud Agent ${admission} was admitted but output could not be written; do not retry automatically`
      : "Unable to write Cloud Agent output"
    const write = deps.write
    if (write) {
      return Effect.tryPromise({
        try: async () => {
          await write(text)
        },
        catch: () => new CloudError(message),
      })
    }
    return Effect.tryPromise({
      try: () =>
        new Promise<void>((resolve, reject) => {
          process.stdout.write(text, (error) => (error ? reject(error) : resolve()))
        }),
      catch: () => new CloudError(message),
    })
  }

  async function writeLine(text: string, deps: Deps) {
    const line = `${text}\n`
    const write = deps.write
    if (write) {
      await write(line)
      return
    }
    await new Promise<void>((resolve, reject) => {
      process.stdout.write(line, (error) => (error ? reject(error) : resolve()))
    })
  }

  function notice(error: unknown, deps: Deps) {
    return print({ streamEventType: "error", data: { message: diagnostic(error) } }, deps).pipe(
      Effect.catch(() => Effect.void),
    )
  }

  const origin = (target: "worker" | "web", env: CloudAuth.Environment) =>
    Effect.try({
      try: () => CloudAuth.hostedOrigin(target, env),
      catch: (error) => CloudAuth.hostedFailure(error),
    })

  const auth = Effect.fn("CloudCommands.auth")(function* (deps: Deps, orgID?: string) {
    const env = deps.env ?? process.env
    return yield* CloudAuth.hosted({ ...(orgID === undefined ? {} : { orgID }), env }, deps.account)
  })

  const client = Effect.fn("CloudCommands.client")(function* (hosted: CloudAuth.Hosted, deps: Deps) {
    const env = deps.env ?? process.env
    const base = yield* origin("worker", env)
    return (deps.make ?? factory)({ origin: base, auth: hosted })
  })

  export const start = Effect.fn("CloudCommands.start")(function* (input: StartInput, deps: Deps = {}) {
    return yield* clean(
      Effect.gen(function* () {
        if (!PromptSchema.safeParse(input.prompt).success) return yield* fail("Cloud Agent prompt is invalid")

        const hosted = yield* auth(deps, input.orgID)
        const defaults = yield* CloudDefaults.resolve(
          {
            ...(input.mode === undefined ? {} : { mode: input.mode }),
            ...(input.model === undefined ? {} : { model: input.model }),
          },
          { env: deps.env ?? process.env, ...deps.defaults },
        )
        const repository = yield* CloudRepository.resolve({
          cwd: input.cwd ?? process.cwd(),
          ...(input.repo === undefined ? {} : { repo: input.repo }),
          ...(input.repoType === undefined ? {} : { type: input.repoType }),
          ...(input.branch === undefined ? {} : { branch: input.branch }),
        })
        const agent = yield* client(hosted, deps)
        const request = {
          message: { prompt: input.prompt },
          agent: { mode: defaults.mode, model: defaults.model },
          repository,
          options: {
            createdOnPlatform: "kilo-cli",
            ...(hosted.organizationID ? { kilocodeOrganizationId: hosted.organizationID } : {}),
          },
        } satisfies AgentStartRequest
        const result = yield* agent.start(request)
        yield* print({ ...result, streamUrl: undefined }, deps, "start")
        if (input.stream) {
          yield* follow(result, hosted, agent, deps)
        }
        return result
      }),
    )
  })

  const follow = Effect.fn("CloudCommands.follow")(function* (
    result: AgentStartResponse,
    hosted: CloudAuth.Hosted,
    agent: AgentClient,
    deps: Deps,
  ) {
    return yield* Effect.gen(function* () {
      const env = deps.env ?? process.env
      const base = yield* origin("worker", env)
      const terminal = () =>
        Effect.runPromise(
          agent.getHostedTurnResult({ sessionId: result.kiloSessionId, messageId: result.messageId }).pipe(
            Effect.map(
              (output) =>
                output.turn !== null &&
                (output.turn.status === "completed" ||
                  output.turn.status === "failed" ||
                  output.turn.status === "interrupted"),
            ),
            Effect.catch(() => Effect.succeed(false)),
          ),
        )
      yield* (deps.stream ?? streamManagedEvents)({
        origin: base,
        auth: hosted,
        sessionID: result.kiloSessionId,
        writeLine: (line) => writeLine(line, deps),
        terminal,
      })
    }).pipe(Effect.catch((error) => notice(error, deps)))
  })

  export const send = Effect.fn("CloudCommands.send")(function* (input: SendInput, deps: Deps = {}) {
    return yield* clean(
      Effect.gen(function* () {
        if (!CloudAgentSessionIdSchema.safeParse(input.sessionID).success) {
          return yield* fail("Cloud Agent session ID is invalid")
        }
        if (!PromptSchema.safeParse(input.prompt).success) return yield* fail("Cloud Agent prompt is invalid")

        const hosted = yield* auth(deps)
        const agent = yield* client(hosted, deps)
        const request = {
          cloudAgentSessionId: input.sessionID,
          message: { prompt: input.prompt },
        } satisfies AgentSendRequest
        const result = yield* agent.send(request)
        yield* print({ ...result, streamUrl: undefined }, deps, "send")
        return result
      }),
    )
  })

  const lookup = Effect.fn("CloudCommands.lookup")(function* (input: LookupInput, deps: Deps) {
    if (!HostedSessionIdSchema.safeParse(input.sessionID).success) {
      return yield* fail("Cloud Agent session ID is invalid")
    }
    if (input.messageID !== undefined && !MessageIdSchema.safeParse(input.messageID).success) {
      return yield* fail("Cloud Agent message ID is invalid")
    }

    const hosted = yield* auth(deps)
    const agent = yield* client(hosted, deps)
    const request: GetHostedTurnResultInput = {
      sessionId: input.sessionID,
      ...(input.messageID === undefined ? {} : { messageId: input.messageID }),
    }
    return yield* agent.getHostedTurnResult(request)
  })

  export const status = Effect.fn("CloudCommands.status")(function* (input: LookupInput, deps: Deps = {}) {
    return yield* clean(
      Effect.gen(function* () {
        const output = yield* lookup(input, deps)
        const result = view(output)
        yield* print(result, deps)
        return result
      }),
    )
  })

  export const result = Effect.fn("CloudCommands.result")(function* (input: LookupInput, deps: Deps = {}) {
    return yield* clean(
      Effect.gen(function* () {
        const output = yield* lookup(input, deps)
        const code = resultExitCode(output.turn?.status ?? "queued")
        yield* print(output.turn === null ? view(output) : output.turn, deps)
        yield* Effect.sync(() => (deps.exit ?? ((value: AgentResultExitCode) => (process.exitCode = value)))(code))
        return output
      }),
    )
  })

  /** A turn keeps the v1 shape; an empty session reports the resolved ID and no turn. */
  function view(output: GetHostedTurnResultOutput): MessageResult | LookupResult {
    return output.turn === null
      ? { cloudAgentSessionId: output.cloudAgentSessionId, turn: null }
      : projectStatus(output.turn)
  }
}

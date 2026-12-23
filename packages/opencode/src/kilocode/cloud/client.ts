import { AccountError, HostedScopes, type HostedScope } from "@/kilocode/account/uts"
import { buildKiloHeaders } from "@kilocode/kilo-gateway"
import { Effect } from "effect"
import z from "zod"
import { CloudAuth } from "./auth"
import {
  AgentSendRequestSchema,
  AgentSendResponseSchema,
  AgentStartRequestSchema,
  AgentStartResponseSchema,
  GetHostedTurnResultInputSchema,
  GetHostedTurnResultOutputSchema,
  type AgentSendRequest,
  type AgentSendResponse,
  type AgentStartRequest,
  type AgentStartResponse,
  type GetHostedTurnResultInput,
  type GetHostedTurnResultOutput,
} from "./contracts"
import { readErrorDetail, withDetail } from "./error-detail"
import { ambiguousAdmissionError, CloudError, ServiceRedirectError, ServiceTransportError } from "./errors"
import { createBearerHttpClient, type BearerRequest } from "./http"
import { createMessageId } from "./message-id"
import type { ServiceOrigin } from "./origin"
import { readBoundedJson } from "./response-json"

const Envelope = z.object({ result: z.object({ data: z.unknown() }) }).strict()

type Admission = "start" | "send"

export interface Interface {
  start(input: AgentStartRequest): Effect.Effect<AgentStartResponse, CloudError | CloudAuth.ResolutionError>
  send(input: AgentSendRequest): Effect.Effect<AgentSendResponse, CloudError | CloudAuth.ResolutionError>
  getHostedTurnResult(
    input: GetHostedTurnResultInput,
  ): Effect.Effect<GetHostedTurnResultOutput, CloudError | CloudAuth.ResolutionError>
}

export interface Options {
  readonly origin: ServiceOrigin
  readonly auth: CloudAuth.Hosted
  readonly fetch?: typeof globalThis.fetch
  /** Overrides message ID creation; tests use it to control the admitted identity. */
  readonly id?: () => string
}

export type Factory = (options: Options) => Interface

/**
 * The hosted Cloud Agent client. Every request mints its own scoped hosted credential; the
 * account stays watched until the response body is consumed or the request fails.
 */
export function createClient(options: Options): Interface {
  const create = options.id ?? createMessageId

  const request = <T>(input: {
    readonly scope: HostedScope
    readonly req: BearerRequest
    readonly decode: (value: unknown) => T
    readonly admission?: Admission
  }): Effect.Effect<T, CloudError | CloudAuth.ResolutionError> =>
    Effect.gen(function* () {
      const token = yield* CloudAuth.hostedBearer(options.auth, input.scope)
      const http = createBearerHttpClient({
        origin: options.origin,
        apiKey: token,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      })
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => options.auth.account.hold()),
        () =>
          Effect.tryPromise({
            try: async () => {
              options.auth.account.check()
              const req = {
                ...input.req,
                headers: {
                  ...input.req.headers,
                  ...buildKiloHeaders(
                    undefined,
                    options.auth.organizationID ? { kilocodeOrganizationId: options.auth.organizationID } : undefined,
                  ),
                },
                signal: input.req.signal
                  ? AbortSignal.any([input.req.signal, options.auth.account.signal])
                  : options.auth.account.signal,
              }
              const result = await exchange(http, token, { ...input, req })
              if (input.admission === undefined) options.auth.account.check()
              return result
            },
            catch: (error) => {
              if (error instanceof AccountError) return CloudAuth.hostedFailure(error, options.auth.organizationID)
              if (input.admission === undefined && options.auth.account.signal.aborted) {
                return CloudAuth.hostedFailure(options.auth.account.signal.reason, options.auth.organizationID)
              }
              return error instanceof CloudError ? error : new CloudError("Cloud Agent request failed")
            },
          }),
        (release) => Effect.sync(release),
      )
    })

  return {
    start(input) {
      return Effect.gen(function* () {
        const parsed = yield* decode(AgentStartRequestSchema, input, "Cloud Agent start request is invalid")
        const id = parsed.message.id ?? create()
        const body = { ...parsed, message: { ...parsed.message, id } }
        return yield* request({
          scope: HostedScopes.write,
          req: {
            method: "POST",
            path: "/trpc/start",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
          decode: (value) => {
            const result = AgentStartResponseSchema.parse(value)
            if (result.messageId !== id) throw ambiguousAdmissionError("start")
            return result
          },
          admission: "start",
        })
      })
    },

    send(input) {
      return Effect.gen(function* () {
        const parsed = yield* decode(AgentSendRequestSchema, input, "Cloud Agent send request is invalid")
        const id = parsed.message.id ?? create()
        const body = { ...parsed, message: { ...parsed.message, id } }
        return yield* request({
          scope: HostedScopes.write,
          req: {
            method: "POST",
            path: "/trpc/send",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
          decode: (value) => {
            const result = AgentSendResponseSchema.parse(value)
            if (result.cloudAgentSessionId !== parsed.cloudAgentSessionId || result.messageId !== id) {
              throw ambiguousAdmissionError("send")
            }
            return result
          },
          admission: "send",
        })
      })
    },

    getHostedTurnResult(input) {
      return Effect.gen(function* () {
        const parsed = yield* decode(GetHostedTurnResultInputSchema, input, "Cloud Agent lookup request is invalid")
        return yield* request({
          scope: HostedScopes.read,
          req: {
            method: "GET",
            path: `/trpc/getHostedTurnResult?input=${encodeURIComponent(JSON.stringify(parsed))}`,
          },
          decode: (value) => {
            const result = GetHostedTurnResultOutputSchema.parse(value)
            if (result.turn !== null) {
              if (result.turn.cloudAgentSessionId !== result.cloudAgentSessionId) {
                throw new CloudError("Cloud Agent returned an invalid response")
              }
              if (parsed.messageId !== undefined && result.turn.messageId !== parsed.messageId) {
                throw new CloudError("Cloud Agent returned an invalid response")
              }
            }
            return result
          },
        })
      })
    },
  }
}

async function exchange<T>(
  http: ReturnType<typeof createBearerHttpClient>,
  token: string,
  input: {
    readonly req: BearerRequest
    readonly decode: (value: unknown) => T
    readonly admission?: Admission
  },
): Promise<T> {
  const response = await http.request(input.req).catch((error: unknown) => {
    if (
      input.admission !== undefined &&
      (error instanceof ServiceTransportError || error instanceof ServiceRedirectError)
    ) {
      throw ambiguousAdmissionError(input.admission)
    }
    throw error
  })

  if (!response.ok) {
    if (input.admission !== undefined && response.status >= 500) {
      await response.body?.cancel().catch(() => undefined)
      throw ambiguousAdmissionError(input.admission)
    }
    const detail = await readErrorDetail(response, [token])
    throw new CloudError(withDetail(statusMessage(response.status), response.status, detail))
  }

  const payload = await readBoundedJson(response).catch(() => {
    if (input.admission !== undefined) throw ambiguousAdmissionError(input.admission)
    throw new CloudError("Cloud Agent returned an invalid response")
  })

  try {
    return input.decode(Envelope.parse(payload).result.data)
  } catch (error) {
    if (error instanceof CloudError) throw error
    if (input.admission !== undefined) throw ambiguousAdmissionError(input.admission)
    throw new CloudError("Cloud Agent returned an invalid response")
  }
}

function decode<T>(schema: z.ZodType<T>, input: unknown, message: string) {
  return Effect.try({
    try: () => schema.parse(input),
    catch: () => new CloudError(message),
  })
}

function statusMessage(status: number) {
  if (status === 401) return "Cloud Agent rejected authentication"
  if (status === 402) return "Cloud Agent requires additional balance"
  if (status === 403) return "Cloud Agent denied the request"
  if (status === 404) return "Cloud Agent session or message was not found"
  if (status >= 500) return "Cloud Agent is temporarily unavailable"
  return "Cloud Agent rejected the request"
}

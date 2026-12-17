import { AccountError, HostedScopes } from "@/kilocode/account/uts"
import { buildKiloHeaders } from "@kilocode/kilo-gateway"
import { Effect } from "effect"
import { CloudAuth } from "./auth"
import { CloudError, ServiceRedirectError, ServiceTransportError } from "./errors"
import { createBearerHttpClient } from "./http"
import type { ServiceOrigin } from "./origin"

/** Cloud's public directory selector for a session-scoped event feed. */
export const PUBLIC_DIRECTORY_PREFIX = "/cloud-agent/sessions/"

const DEFAULT_POLL_MS = 5_000

export interface Options {
  readonly origin: ServiceOrigin
  readonly auth: CloudAuth.Hosted
  /** The displayed Kilo web session ID whose feed is followed. */
  readonly sessionID: string
  /** Writes one event payload as a single JSONL line. */
  readonly writeLine: (line: string) => void | Promise<void>
  /** Whether the admitted turn reached a terminal state. */
  readonly terminal: () => Promise<boolean>
  readonly pollMs?: number
  readonly fetch?: typeof globalThis.fetch
}

/**
 * Follows the session-scoped managed event feed and prints each SSE payload as one JSONL line.
 * The feed is long-lived, so the turn's own terminal state decides when to stop; the event
 * contents are only relayed, never interpreted.
 */
export function streamManagedEvents(options: Options): Effect.Effect<void, CloudError | CloudAuth.ResolutionError> {
  return Effect.gen(function* () {
    const token = yield* CloudAuth.hostedBearer(options.auth, HostedScopes.read)
    const http = createBearerHttpClient({
      origin: options.origin,
      apiKey: token,
      timeoutMs: 0,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => options.auth.account.hold()),
      () =>
        Effect.tryPromise({
          try: async () => {
            options.auth.account.check()
            const response = await http.request({
              method: "GET",
              path: `/kilo/event?directory=${encodeURIComponent(PUBLIC_DIRECTORY_PREFIX + options.sessionID)}`,
              headers: {
                accept: "text/event-stream",
                ...buildKiloHeaders(
                  undefined,
                  options.auth.organizationID ? { kilocodeOrganizationId: options.auth.organizationID } : undefined,
                ),
              },
              signal: options.auth.account.signal,
            })
            try {
              options.auth.account.check()
            } catch (error) {
              await response.body?.cancel().catch(() => undefined)
              throw error
            }
            if (!response.ok) {
              await response.body?.cancel().catch(() => undefined)
              throw new CloudError(
                response.status >= 500
                  ? "Managed event stream is temporarily unavailable"
                  : "Managed event stream was refused",
              )
            }
            await consume(response, options)
          },
          catch: (error) => {
            if (error instanceof AccountError) return CloudAuth.hostedFailure(error, options.auth.organizationID)
            if (options.auth.account.signal.aborted) {
              return CloudAuth.hostedFailure(options.auth.account.signal.reason, options.auth.organizationID)
            }
            return error instanceof CloudError
              ? error
              : error instanceof ServiceTransportError || error instanceof ServiceRedirectError
                ? new CloudError("Unable to reach the managed event stream")
                : new CloudError("Managed event stream failed")
          },
        }),
      (release) => Effect.sync(release),
    )
  })
}

async function consume(response: Response, options: Options) {
  const body = response.body
  if (!body) throw new CloudError("Managed event stream is unavailable")
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let data: string[] = []
  let stopped = false

  const stop = () => {
    if (stopped) return
    stopped = true
    void reader.cancel().catch(() => undefined)
  }

  void (async () => {
    for (;;) {
      if (stopped) return
      await sleep(options.pollMs ?? DEFAULT_POLL_MS)
      if (stopped) return
      if (await options.terminal().catch(() => false)) return stop()
    }
  })()

  try {
    for (;;) {
      if (stopped) return
      const chunk = await reader.read()
      if (chunk.done) return
      buffer += decoder.decode(chunk.value, { stream: true })
      let index = buffer.indexOf("\n")
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "")
        buffer = buffer.slice(index + 1)
        if (line === "") {
          if (data.length > 0) await options.writeLine(data.join("\n"))
          data = []
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":")
          if (colon >= 0 && line.slice(0, colon) === "data") {
            data.push(line.slice(colon + 1).replace(/^ /, ""))
          }
        }
        index = buffer.indexOf("\n")
      }
    }
  } finally {
    stopped = true
    await reader.cancel().catch(() => undefined)
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

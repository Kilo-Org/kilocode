// Host-local OAuth transport: the generated integration client keeps its real success envelope and declared
// errors, while this fetch wrapper alone recognizes the managed sign-in throttle's undeclared 429 response and
// carries its decoded interval as this request's private cause.

/** The typed interval of one managed sign-in throttle response; never read from a generic status. */
export class ManagedConnectThrottle extends Error {
  constructor(readonly seconds: number) {
    super("Managed sign-in is rate limited")
    this.name = "ManagedConnectThrottle"
  }
}

/** The server clamps the managed hint to 1..600 and defaults 60 when the body names the throttle without a value. */
const bounded = (value: number | undefined) => Math.min(600, Math.max(1, Math.floor(value ?? 60)))

/**
 * The real interval of a managed sign-in throttle, or undefined when the response is not one. The body must name
 * `rate_limited`; `Retry-After` is only its fallback. An untyped 429 stays the client's generic failure.
 */
export function decodeThrottle(status: number, retryAfter: string | null, body: string): number | undefined {
  if (status !== 429) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null || !("error" in parsed) || parsed.error !== "rate_limited")
    return undefined
  if (
    "retryAfterSeconds" in parsed &&
    typeof parsed.retryAfterSeconds === "number" &&
    Number.isFinite(parsed.retryAfterSeconds)
  )
    return bounded(parsed.retryAfterSeconds)
  return bounded(retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined)
}

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

/** Reads a small undeclared error body without retaining bytes beyond the budget. */
async function readBounded(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let size = 0
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.byteLength
      if (size > 4096) return undefined
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    return undefined
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Wraps a fetch so only the managed connect request throws its own typed interval. */
export function oauthFetch(base: Fetch): Fetch {
  return async (input, init) => {
    const response = await base(input, init)
    if (response.status !== 429) return response
    const method = init?.method ?? (input instanceof Request ? input.method : "GET")
    const url = input instanceof Request ? input.url : input
    if (method !== "POST" || new URL(url).pathname !== "/api/integration/kilo/connect/oauth") return response
    // An undeclared 429 has no body contract in the generated client; it ignores these bytes.
    const body = await readBounded(response)
    if (body === undefined) return response
    const seconds = decodeThrottle(response.status, response.headers.get("retry-after"), body)
    if (seconds === undefined) return response
    throw new ManagedConnectThrottle(seconds)
  }
}

/** The typed interval carried by a generated-client Transport failure, or undefined for any other rejection. */
export function throttleCause(error: unknown): number | undefined {
  if (!(error instanceof Error) || !(error.cause instanceof ManagedConnectThrottle)) return undefined
  return error.cause.seconds
}

/** Extracts a device confirmation code from OAuth instructions, or `""` for no-code browser sign-in prose. */
export function confirmationCode(instructions: string | undefined): string {
  const trimmed = instructions?.trim()
  if (!trimmed) return ""
  const matched = trimmed.match(/code(?:\s+matches)?:\s*(\S+)/i)?.[1]
  if (matched) return matched
  return /\s/.test(trimmed) ? "" : trimmed
}

/** Validated device challenge from a generated OAuth connect response. */
export function readChallenge(result: {
  url: string
  instructions: string
  time: { expires: number }
}): { code?: string; verificationUrl: string; expires: number } | undefined {
  if (
    typeof result.url !== "string" ||
    typeof result.instructions !== "string" ||
    !Number.isFinite(result.time?.expires)
  )
    return
  const fromURL = URL.canParse(result.url) ? new URL(result.url).searchParams.get("code") : null
  return {
    code: fromURL ?? result.instructions.match(/code:\s*(\S+)/i)?.[1],
    verificationUrl: result.url,
    expires: result.time.expires,
  }
}

export function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error && "message" in error && typeof error.message === "string")
    return error.message
  return String(error)
}

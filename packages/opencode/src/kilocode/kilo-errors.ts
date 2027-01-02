import type { NamedError } from "@opencode-ai/core/util/error"
import { isRecord } from "@/util/record"
import { messages, refusal, resolveKey } from "./provider/static-key"

export const KILO_ERROR_CODES = {
  PAID_MODEL_AUTH_REQUIRED: "PAID_MODEL_AUTH_REQUIRED",
  PROMOTION_MODEL_LIMIT_REACHED: "PROMOTION_MODEL_LIMIT_REACHED",
  /** The gateway rejected the stored credential: the user was signed out and has to sign in again. */
  INVALID_TOKEN: "INVALID_TOKEN",
} as const

export type KiloErrorCode = (typeof KILO_ERROR_CODES)[keyof typeof KILO_ERROR_CODES]

const KILO_ERROR_CODE_VALUES = Object.values(KILO_ERROR_CODES) as string[]

/**
 * Check if an error is a Kilo-specific error (has a known Kilo error code in responseBody).
 * Currently all Kilo errors are non-retryable, but this may change in the future.
 */
export function isKiloError(error: ReturnType<NamedError["toObject"]>): boolean {
  return parseKiloErrorCode(error) !== undefined
}

/**
 * Get a user-friendly title for a Kilo error code.
 */
export function kiloErrorTitle(code: KiloErrorCode): string {
  switch (code) {
    case KILO_ERROR_CODES.PAID_MODEL_AUTH_REQUIRED:
      return "You need to sign in to use this model"
    case KILO_ERROR_CODES.PROMOTION_MODEL_LIMIT_REACHED:
      return "You need to sign up to keep going"
    case KILO_ERROR_CODES.INVALID_TOKEN:
      return "You've been signed out of Kilo"
  }
}

/**
 * Get a user-friendly description for a Kilo error code.
 */
export function kiloErrorDescription(code: KiloErrorCode): string {
  switch (code) {
    case KILO_ERROR_CODES.PAID_MODEL_AUTH_REQUIRED:
      return "Sign in or create an account to access over 500 models, use credits at cost, or bring your own key."
    case KILO_ERROR_CODES.PROMOTION_MODEL_LIMIT_REACHED:
      return "Sign up for free to continue and explore 500 other models. Takes 2 minutes, no credit card required. Or come back later."
    case KILO_ERROR_CODES.INVALID_TOKEN:
      return "Your Kilo session is no longer valid. Sign in again, then resend your message."
  }
}

/**
 * Show a warning toast with the appropriate Kilo error title/description.
 * Caller should check isKiloError() first.
 */
export function showKiloErrorToast(
  error: ReturnType<NamedError["toObject"]>,
  toast: { show: (opts: { variant: "warning"; title: string; message: string; duration: number }) => void },
): void {
  const code = parseKiloErrorCode(error)
  if (!code) return
  toast.show({
    variant: "warning",
    title: kiloErrorTitle(code),
    message: kiloErrorDescription(code),
    duration: 5000,
  })
}

/**
 * One-line form for output that cannot render a card, such as `kilo run`.
 */
export function kiloErrorLine(error: ReturnType<NamedError["toObject"]>): string | undefined {
  const code = parseKiloErrorCode(error)
  if (!code) return undefined
  const key = resolveKey()
  if (code === KILO_ERROR_CODES.INVALID_TOKEN && (key.kind === "key" || key.kind === "proxy"))
    // parseKiloErrorCode found a code, so the body is JSON.
    return messages.rejected(
      key.value,
      isRecord(error.data) ? refusal(String(error.data.responseBody)) : undefined,
      isRecord(error.data) && typeof error.data.statusCode === "number" ? error.data.statusCode : undefined,
    )
  if (key.kind === "key" || key.kind === "proxy")
    return `${kiloErrorTitle(code)}. Check KILO_API_KEY, or unset it to use your signed-in Kilo account (kilo account login).`
  return `${kiloErrorTitle(code)}. Run \`kilo account login\` to connect to Kilo Gateway.`
}

/**
 * Extract the specific Kilo error code from an APIError's responseBody.
 * Returns the code string if found, undefined otherwise.
 *
 * Note: We check error.name === "APIError" directly instead of using
 * MessageV2.APIError.isInstance() to avoid a circular dependency
 * (message-v2.ts re-exports from this file).
 */
export function parseKiloErrorCode(error: ReturnType<NamedError["toObject"]>): KiloErrorCode | undefined {
  if (error.name !== "APIError") return undefined
  const data = isRecord(error.data) ? error.data : undefined
  const responseBody = data?.responseBody
  if (typeof responseBody !== "string") return undefined
  try {
    const body = JSON.parse(responseBody)
    // Backend sends: { error: { code: "PAID_MODEL_AUTH_REQUIRED" } }
    // or: { code: "PROMOTION_MODEL_LIMIT_REACHED" }
    const code = body?.error?.code ?? body?.code
    if (typeof code !== "string" || !KILO_ERROR_CODE_VALUES.includes(code)) return undefined
    // INVALID_TOKEN is a generic name, so it only counts on the 401 the gateway sends with it.
    if (code === KILO_ERROR_CODES.INVALID_TOKEN && data?.statusCode !== 401) return undefined
    return code as KiloErrorCode
  } catch {}
  return undefined
}

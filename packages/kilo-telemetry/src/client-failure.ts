/**
 * Structured, PII-free client flow failures.
 *
 * Every field is a bounded enum or slug from a fixed allowlist. Raw error
 * messages, paths, emails, tokens, and prompts can never reach PostHog:
 * any reason outside the allowlist collapses to "unknown".
 */
export const CLIENT_SURFACES = ["cli", "vscode", "jetbrains", "desktop"] as const
export type ClientSurface = (typeof CLIENT_SURFACES)[number]

export const CLIENT_FLOWS = [
  "sign_in",
  "org_switch",
  "profile_load",
  "model_catalog",
  "commit_message",
  "notifications",
] as const
export type ClientFlow = (typeof CLIENT_FLOWS)[number]

export const CLIENT_FAILURE_REASONS = [
  "already_signed_in",
  "account_busy",
  "account_mismatch",
  "browser_unavailable",
  "cancelled",
  "catalog_miss",
  "catalog_unavailable",
  "denied",
  "expired",
  "forbidden",
  "generation_failed",
  "inactive",
  "invalid_request",
  "invalid_response",
  "network_error",
  "not_available_in_this_mode",
  "not_found",
  "organization_access_blocked",
  "profile_rejected",
  "rate_limited",
  "reconnect_required",
  "revocation_pending",
  "sign_in_in_progress",
  "signed_out",
  "store_inconsistent",
  "store_prerequisite_absent",
  "store_unavailable",
  "timeout",
  "unauthorized",
  "unavailable",
  "unknown",
] as const
export type ClientFailureReason = (typeof CLIENT_FAILURE_REASONS)[number]

export interface ClientFailureInput {
  surface: ClientSurface
  flow: ClientFlow
  reason: string
  http_status?: number
  app_version?: string
}

export interface ClientFailureProperties extends Record<string, unknown> {
  surface: ClientSurface
  flow: ClientFlow
  reason: ClientFailureReason
  http_status?: number
  app_version: string
}

const versionPattern = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/

export function sanitizeClientFailureReason(value: unknown): ClientFailureReason {
  if (typeof value !== "string") return "unknown"
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48)
  return CLIENT_FAILURE_REASONS.find((reason) => reason === slug) ?? "unknown"
}

export function sanitizeAppVersion(value: unknown): string {
  return typeof value === "string" && versionPattern.test(value) ? value : "unknown"
}

export function sanitizeClientFailure(input: unknown, fallbackVersion?: string): ClientFailureProperties | null {
  if (typeof input !== "object" || input === null) return null
  const data: Record<string, unknown> = { ...input }
  const surface = CLIENT_SURFACES.find((item) => item === data.surface)
  const flow = CLIENT_FLOWS.find((item) => item === data.flow)
  if (!surface || !flow) return null
  const status = data.http_status
  return {
    surface,
    flow,
    reason: sanitizeClientFailureReason(data.reason),
    ...(typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
      ? { http_status: status }
      : {}),
    app_version: sanitizeAppVersion(data.app_version ?? fallbackVersion),
  }
}

/** The host surface from the env every Kilo client already sets; unknown hosts count as the CLI. */
export function clientSurfaceFromEnv(env: Record<string, string | undefined> = process.env): ClientSurface {
  const value = (env.KILO_PLATFORM ?? env.KILO_CLIENT ?? "").trim().toLowerCase()
  return value === "vscode" || value === "jetbrains" || value === "desktop" ? value : "cli"
}

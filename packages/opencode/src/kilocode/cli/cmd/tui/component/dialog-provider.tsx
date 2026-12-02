/**
 * Kilo-specific overrides for the provider dialog.
 *
 * Exports constants and renderers consumed by the shared upstream
 * `dialog-provider.tsx` so the upstream diff stays minimal.
 */

import type { JSX } from "solid-js"
import type { RGBA } from "@opentui/core"
import type { ProviderAuthAuthorization, ProviderFailure } from "@kilocode/sdk/v2"
import { KiloAutoMethod } from "@/kilocode/components/dialog-kilo-auto-method"
export { selectProvider } from "@/kilocode/anaconda-desktop/tui/setup"
export { cancelKiloDeviceAuthorization } from "@/kilocode/components/dialog-kilo-auto-method"

const MANAGED_FAILURE_REASONS: Record<string, true> = {
  already_signed_in: true,
  account_busy: true,
  account_mismatch: true,
  cancelled: true,
  denied: true,
  expired: true,
  inactive: true,
  invalid_request: true,
  revocation_pending: true,
  store_unavailable: true,
  unavailable: true,
  sign_in_in_progress: true,
  not_available_in_this_mode: true,
  rate_limited: true,
}

/**
 * The managed Kilo wire marks every authorize failure with a typed `data.reason`; the legacy
 * wire never sets one. That marker identifies a managed response even when this client was not
 * started with the opt-in, such as a legacy TUI attached to a managed server.
 */
export function isManagedKiloFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("data" in error)) return false
  const { data } = error
  if (typeof data !== "object" || data === null || !("reason" in data)) return false
  return typeof data.reason === "string" && MANAGED_FAILURE_REASONS[data.reason] === true
}


/**
 * The managed Kilo wire refuses an authorize request while another attempt owns the sign-in with
 * `sign_in_in_progress`. That refusal belongs to the new attempt, so the caller keeps the running
 * attempt's dialog instead of clearing the stack. The legacy wire never answers this way.
 */
export function isSignInInProgress(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("data" in error)) return false
  const { data } = error
  if (typeof data !== "object" || data === null || !("reason" in data)) return false
  return data.reason === "sign_in_in_progress"
}

// ---------------------------------------------------------------------------
// Failed-state gutter/description helpers
// ---------------------------------------------------------------------------

/**
 * Returns a red `!` gutter element when the provider is in a failed auth state,
 * or `undefined` if not failed and not connected (falls through to default check).
 */
export function renderGutter(
  providerID: string,
  failed: string[],
  theme: { error: RGBA },
): (() => JSX.Element) | undefined {
  if (!failed.includes(providerID)) return undefined
  return () => <text fg={theme.error}>!</text>
}

/**
 * Human-readable reason a provider failed to load, keyed by the typed
 * `kind` the server reports. Keep this copy in sync with the VS Code
 * extension's equivalent mapping.
 */
function failureMessage(failure: ProviderFailure): string {
  switch (failure.kind) {
    case "unauthorized":
      return `Credentials rejected${failure.status ? ` (HTTP ${failure.status})` : ""} — sign in again`
    case "unauthenticated":
      return "Not signed in — sign in to continue"
    case "network":
      return "Couldn't reach the provider — check your connection"
    case "http":
      return `Provider error${failure.status ? ` (HTTP ${failure.status})` : ""}`
    case "schema":
      return "Unexpected response from the provider"
  }
}

/**
 * Returns a description suffix when the provider has encountered an error,
 * or `undefined` to leave the default description unchanged. Prefers the
 * typed failure reason when the server reports one; falls back to a generic
 * message for older servers that only send provider IDs.
 */
export function failedDescription(providerID: string, failed: string[], failures: ProviderFailure[] = []): string | undefined {
  if (!failed.includes(providerID)) return undefined
  const failure = failures.find((item) => item.providerID === providerID)
  return failure ? `(${failureMessage(failure)})` : "(connection error — click to reconnect)"
}

// ---------------------------------------------------------------------------
// Provider priority (replaces upstream map entirely)
// ---------------------------------------------------------------------------

export const PROVIDER_PRIORITY: Record<string, number> = {
  kilo: -1,
  anthropic: 0,
  "github-copilot": 1,
  openai: 2,
  google: 3,
  "anaconda-desktop": 4,
}

// ---------------------------------------------------------------------------
// Provider descriptions shown next to the name in the selection list
// ---------------------------------------------------------------------------

export const PROVIDER_DESCRIPTIONS: Record<string, string> = {
  kilo: "(Recommended)",
  anthropic: "(Claude Max or API key)",
  openai: "(ChatGPT login or API key)",
  "anaconda-desktop": "(Local models)",
}

export const PROVIDER_TITLES: Record<string, string> = {
  openai: "OpenAI / Codex",
}

/** Local OpenAI-compatible providers where API key is optional (localhost). */
export const LOCAL_OPTIONAL_API_KEY = new Set(["atomic-chat", "lmstudio"])

export function isLocalOptionalApiKey(providerID: string) {
  return LOCAL_OPTIONAL_API_KEY.has(providerID)
}

export const LOCAL_API_KEY_PLACEHOLDER = "local"

// ---------------------------------------------------------------------------
// Auto-method renderer
// ---------------------------------------------------------------------------

/**
 * If the provider is Kilo Gateway, renders the custom `KiloAutoMethod`
 * component that handles device-auth + org selection.
 *
 * Returns `undefined` for every other provider so the caller can fall
 * through to the default `AutoMethod`.
 */
export function renderAutoMethod(opts: {
  providerID: string
  title: string
  index: number
  authorization: ProviderAuthAuthorization
  useSDK: () => any
  useTheme: () => any
  DialogModel: any
}): (() => JSX.Element) | undefined {
  if (opts.providerID !== "kilo") return undefined
  return () => (
    <KiloAutoMethod
      providerID={opts.providerID}
      title={opts.title}
      index={opts.index}
      authorization={opts.authorization}
      useSDK={opts.useSDK}
      useTheme={opts.useTheme}
      DialogModel={opts.DialogModel}
    />
  )
}

// ---------------------------------------------------------------------------
// API-key dialog description
// ---------------------------------------------------------------------------

/**
 * Returns a custom description element for the API-key dialog when the
 * provider is Kilo Gateway. Returns `undefined` otherwise.
 */
export function renderApiDescription(
  providerID: string,
  theme: { textMuted: RGBA; text: RGBA; primary: RGBA },
): (() => JSX.Element) | undefined {
  if (providerID === "atomic-chat") {
    return () => (
      <text fg={theme.textMuted}>
        Connect to Atomic Chat on this machine (default http://127.0.0.1:1337). Leave API key empty for local server.
      </text>
    )
  }
  if (providerID !== "kilo") return undefined
  return () => (
    <box gap={1}>
      <text fg={theme.textMuted}>
        Kilo Gateway gives you access to all the best coding models at the cheapest prices with a single API key.
      </text>
      <text fg={theme.text}>
        Go to <span style={{ fg: theme.primary }}>https://kilo.ai/gateway</span> to get a key
      </text>
    </box>
  )
}

export function apiKeyPlaceholder(providerID: string) {
  return isLocalOptionalApiKey(providerID) ? "Optional for localhost" : "API key"
}

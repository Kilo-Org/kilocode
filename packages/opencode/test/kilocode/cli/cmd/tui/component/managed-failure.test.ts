import { expect, test } from "bun:test"
import {
  alreadySignedInMessage,
  isManagedKiloFailure,
  isNotAvailableInThisMode,
  isSignInInProgress,
} from "@/kilocode/cli/cmd/tui/component/managed-failure"

// Mirrors AccountFailureReason in @/kilocode/account/wire. The module's `satisfies` turns a wire
// change into a typecheck error; this list pins the runtime result for every canonical reason.
const WIRE_REASONS = [
  "already_signed_in",
  "account_busy",
  "account_mismatch",
  "browser_unavailable",
  "cancelled",
  "denied",
  "expired",
  "inactive",
  "invalid_request",
  "reconnect_required",
  "revocation_pending",
  "store_inconsistent",
  "store_prerequisite_absent",
  "store_unavailable",
  "unavailable",
  "sign_in_in_progress",
  "not_available_in_this_mode",
  "rate_limited",
] as const

test("every canonical wire failure reason is a managed failure", () => {
  for (const reason of WIRE_REASONS) {
    expect(isManagedKiloFailure({ name: "BadRequest", data: { reason } }), reason).toBe(true)
  }
})

test("a legacy or malformed error stays on the legacy path", () => {
  expect(isManagedKiloFailure({ name: "ProviderAuthValidationFailed", data: { message: "x" } })).toBe(false)
  expect(isManagedKiloFailure({ data: { reason: "something_else" } })).toBe(false)
  expect(isManagedKiloFailure({ data: { reason: 1 } })).toBe(false)
  expect(isManagedKiloFailure(undefined)).toBe(false)
  expect(isManagedKiloFailure("rate_limited")).toBe(false)
})

test("a peer refusal is recognized for the server-host guidance", () => {
  expect(isNotAvailableInThisMode({ data: { reason: "not_available_in_this_mode" } })).toBe(true)
  expect(isNotAvailableInThisMode({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } })).toBe(true)
  expect(isNotAvailableInThisMode({ data: { reason: "invalid_request" } })).toBe(false)
  expect(isNotAvailableInThisMode({ data: { message: "x" } })).toBe(false)
  expect(isNotAvailableInThisMode(undefined)).toBe(false)
})

test("already_signed_in becomes guidance instead of the raw wire error", () => {
  const raw = { name: "BadRequest", data: { reason: "already_signed_in" } }
  const message = alreadySignedInMessage(raw)
  expect(message).toBe(
    "Kilo Gateway is already signed in. Use /teams to switch organizations or /profile to manage your account.",
  )
  expect(message).not.toContain(JSON.stringify(raw))
  expect(message).not.toContain("BadRequest")
  expect(alreadySignedInMessage({ name: "BadRequest", data: { reason: "sign_in_in_progress" } })).toBeUndefined()
  expect(alreadySignedInMessage({ data: { message: "x" } })).toBeUndefined()
  expect(alreadySignedInMessage(undefined)).toBeUndefined()
})

test("only sign_in_in_progress keeps the running attempt's dialog", () => {
  expect(isSignInInProgress({ data: { reason: "sign_in_in_progress" } })).toBe(true)
  expect(isSignInInProgress({ data: { reason: "store_inconsistent" } })).toBe(false)
  expect(isSignInInProgress({ data: {} })).toBe(false)
})

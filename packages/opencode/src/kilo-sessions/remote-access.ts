import { AccountError } from "@/kilocode/account/uts"

export class RemoteAccessError extends Error {
  constructor(
    readonly outcome: "signed_out" | "reconnect_required" | "unavailable" | "rate_limited",
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
  }
}

export class RemoteRegistrationUncertain extends Error {
  constructor(cause: unknown) {
    super("Could not verify remote registration; the local session was kept", { cause })
  }
}

export function remoteAccessError(error: unknown): RemoteAccessError {
  if (error instanceof RemoteAccessError) return error
  if (error instanceof AccountError) {
    switch (error.reason) {
      case "inactive":
      case "reconnect_required":
      case "revocation_pending":
      case "store_inconsistent":
        return new RemoteAccessError(
          "reconnect_required",
          "Reconnect your Kilo account. Run `kilo account logout`, then `kilo account login`.",
        )
      case "not_available_in_this_mode":
      case "store_prerequisite_absent":
        return new RemoteAccessError("reconnect_required", "Remote access is unavailable in this account mode.")
      case "rate_limited":
        return new RemoteAccessError(
          "rate_limited",
          "Kilo is rate-limiting remote access. Try again shortly.",
          error.retryAfterSeconds,
        )
      default:
        return new RemoteAccessError("unavailable", "Could not reach Kilo. Try again.", error.retryAfterSeconds)
    }
  }
  return new RemoteAccessError("unavailable", "Could not reach Kilo. Try again.")
}

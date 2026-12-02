import { AccountError, EventsReauthorizationRequired } from "@/kilocode/account/uts"

export const PRESENCE_SIGN_IN = "Sign in to Kilo to share which sessions you are viewing: `kilo account login`."
export const PRESENCE_REAUTHORIZE =
  "To share which sessions you are viewing, run `kilo account logout` and then `kilo account login`."

export type PresenceCredential = { token: string; owner: string; isCurrent: () => boolean }

export type PresenceCredentialState =
  | { kind: "ready"; credential: PresenceCredential }
  | { kind: "signed_out" }
  | { kind: "retry"; message: string }
  | { kind: "refused"; message: string }

/** A refusal needs the user to sign in again; every other failure is worth retrying. */
export function classifyPresenceFailure(error: unknown): PresenceCredentialState {
  if (error instanceof EventsReauthorizationRequired) return { kind: "refused", message: PRESENCE_REAUTHORIZE }
  if (error instanceof AccountError && error.reason === "inactive")
    return { kind: "refused", message: error.message }
  return { kind: "retry", message: error instanceof Error ? error.message : "Kilo presence is unavailable" }
}

export async function readPresenceCredential(
  load: () => Promise<PresenceCredential | undefined>,
): Promise<PresenceCredentialState> {
  try {
    const credential = await load()
    return credential ? { kind: "ready", credential } : { kind: "signed_out" }
  } catch (error) {
    return classifyPresenceFailure(error)
  }
}

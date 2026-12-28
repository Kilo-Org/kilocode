import type { Argv } from "yargs"
import type { KilocodeBalance, KilocodeProfile, Organization } from "@kilocode/kilo-gateway"
import { serveAccount } from "../../account/serve"
import { AccountError } from "../../account/uts"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"

interface Info {
  name: string | null
  email: string
  team: string
  organizationId: string | null
  balance: number
  balanceScope?: "organization" | "personal"
}

export function payload(input: {
  profile: KilocodeProfile
  balance: KilocodeBalance | null
  organizationId?: string | null
  balanceScope?: "organization" | "personal"
}): Info {
  const org = input.profile.organizations?.find((item) => item.id === input.organizationId)
  return {
    name: input.profile.name ?? null,
    email: input.profile.email,
    team: org?.name || (input.organizationId ?? "Personal"),
    organizationId: input.organizationId ?? null,
    balance: input.balance?.balance ?? 0,
    ...(input.balanceScope ? { balanceScope: input.balanceScope } : {}),
  }
}

export function format(info: Info): string {
  const balance =
    info.organizationId !== null && info.balanceScope === "personal"
      ? `Personal balance: $${info.balance.toFixed(2)}`
      : `Balance: $${info.balance.toFixed(2)}`
  const lines = [
    ...(info.name ? [`Name: ${info.name}`] : []),
    `Email: ${info.email}`,
    `Team: ${info.team}`,
    balance,
  ]
  return lines.join("\n")
}

/** The managed account projection the command prints. Structurally the `serveAccount.profile` payload. */
export type AccountRead =
  | {
      state: { state: "signed_in"; version?: string | null }
      profile: { email: string; name: string | null }
      balance?: number
      balanceScope?: "organization" | "personal"
      organization?: string
      context?: {
        profile?: { organizations?: Organization[] }
        state?: {
          status: string
          lockedOrganizationId?: string | null
          lockedOrganization?: { name: string; status: string }
        }
      }
    }
  | { state: { state: string; reason?: string; retryAfterSeconds?: number }; profile?: undefined }

/**
 * A user-facing message for an account failure reason, or undefined when the reason has no dedicated
 * wording. Shared by failed account states and thrown `AccountError`s so both read the same way.
 */
function failureMessage(reason: string | undefined, retryAfterSeconds?: number): string | undefined {
  if (reason === "rate_limited")
    return retryAfterSeconds === undefined
      ? "Kilo is rate-limiting profile reads. Retry shortly."
      : `Kilo is rate-limiting profile reads. Retry in ${retryAfterSeconds} seconds.`
  if (reason === "unavailable" || reason === "store_unavailable")
    return "Kilo profile is temporarily unavailable. Check your connection and try again."
  if (reason === "account_busy") return "Another Kilo account operation is running. Try again shortly."
  if (reason === "inactive")
    return "Your Kilo sign-in is inactive. Run `kilo account logout`, then `kilo account login`."
  if (reason === "account_mismatch")
    return "Kilo could not confirm the signed-in account. Run `kilo account logout`, then `kilo account login`."
  return undefined
}

interface Args {
  json: boolean
  read?: () => Promise<AccountRead>
  error?: (msg: string) => void
  exit?: (code: number) => void
}

export const ProfileCommand = cmd({
  command: "profile",
  describe: "show Kilo account profile",
  builder: (yargs: Argv) =>
    yargs.option("json", {
      describe: "output profile as JSON",
      type: "boolean",
      default: false,
    }),
  handler: async (args) => {
    await handle({ json: args.json })
  },
})

export async function handle(args: Args) {
  const error = args.error ?? UI.error
  const exit = args.exit ?? ((code: number) => (process.exitCode = code))
  const read: () => Promise<AccountRead> =
    args.read ?? (() => serveAccount.profile(false, AbortSignal.timeout(30_000)))

  const result = await read().catch((err: unknown) => {
    const aborted =
      (err instanceof Error || err instanceof DOMException) &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    const known =
      err instanceof AccountError
        ? failureMessage(err.reason, err.retryAfterSeconds)
        : aborted
          ? failureMessage("unavailable")
          : undefined
    error(
      known ??
        (err instanceof Error && err.message
          ? `Could not load your Kilo profile, try again later (${err.message})`
          : "Could not load your Kilo profile, try again later"),
    )
    exit(1)
    return undefined
  })
  if (!result) return

  if (result.state.state !== "signed_in" || !("profile" in result) || !result.profile) {
    if (result.state.state === "signed_out") {
      error("Not signed in to Kilo. Run `kilo account login` to sign in.")
    } else if (result.state.state === "pending") {
      error("Kilo sign-in is still pending. Finish signing in and try again.")
    } else {
      const state = result.state
      error(
        ("reason" in state ? failureMessage(state.reason, state.retryAfterSeconds) : undefined) ??
          "Your Kilo session is not active. Run `kilo account status` for details.",
      )
    }
    exit(1)
    return
  }

  const profile = result.profile
  const balance = "balance" in result ? result.balance : undefined
  const organizationId = result.organization ?? null
  const state = result.context?.state
  const lockedOrganization = state?.status === "available" ? state.lockedOrganization : undefined
  const locked =
    organizationId !== null &&
    state?.lockedOrganizationId === organizationId &&
    lockedOrganization?.status === "available"
      ? {
          id: organizationId,
          name: lockedOrganization.name,
          role:
            result.context?.profile?.organizations?.find((item) => item.id === organizationId)?.role ??
            "member",
        }
      : undefined
  const organizations = locked ? [locked] : result.context?.profile?.organizations
  const info = payload({
    profile: {
      email: profile.email,
      ...(profile.name == null ? {} : { name: profile.name }),
      ...(organizations === undefined ? {} : { organizations }),
    },
    balance: balance === undefined ? null : { balance },
    organizationId,
    balanceScope: ("balanceScope" in result ? result.balanceScope : undefined) ?? "personal",
  })

  if (args.json) {
    console.log(JSON.stringify(info, null, 2))
    return
  }

  process.stdout.write(format(info) + "\n")
}

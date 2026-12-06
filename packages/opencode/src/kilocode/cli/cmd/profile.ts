import type { Argv } from "yargs"
import type { KilocodeBalance, KilocodeProfile } from "@kilocode/kilo-gateway"
import { serveAccount } from "../../account/serve"
import { cmd } from "../../../cli/cmd/cmd"
import { UI } from "../../../cli/ui"

interface Info {
  name: string | null
  email: string
  team: string
  organizationId: string | null
  balance: number
}

export function payload(input: {
  profile: KilocodeProfile
  balance: KilocodeBalance | null
  organizationId?: string | null
}): Info {
  const org = input.profile.organizations?.find((item) => item.id === input.organizationId)
  return {
    name: input.profile.name ?? null,
    email: input.profile.email,
    team: org?.name ?? "Personal",
    organizationId: input.organizationId ?? null,
    balance: input.balance?.balance ?? 0,
  }
}

export function format(info: Info): string {
  const lines = [
    ...(info.name ? [`Name: ${info.name}`] : []),
    `Email: ${info.email}`,
    `Team: ${info.team}`,
    `Balance: $${info.balance.toFixed(2)}`,
  ]
  return lines.join("\n")
}

/** The managed account projection the command prints. Structurally the `serveAccount.read(true)` result. */
export type AccountRead =
  | { state: { state: "pending" } }
  | { state: { state: "signed_out" } }
  | { state: { state: "failed"; reason: string; retryAfterSeconds?: number } }
  | { state: { state: "signed_in"; version?: string | null }; profile: { email: string; name: string | null }; balance?: number }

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
  const read: () => Promise<AccountRead> = args.read ?? (() => serveAccount.read(true))

  const result = await read().catch((err: unknown) => {
    error(
      err instanceof Error && err.message
        ? `Could not load your Kilo profile, try again later (${err.message})`
        : "Could not load your Kilo profile, try again later",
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
    } else if (result.state.state === "failed" && result.state.reason === "rate_limited") {
      error(
        result.state.retryAfterSeconds === undefined
          ? "Kilo is rate-limiting profile reads. Retry shortly."
          : `Kilo is rate-limiting profile reads. Retry in ${result.state.retryAfterSeconds} seconds.`,
      )
    } else if (result.state.state === "failed" && result.state.reason === "unavailable") {
      error("Kilo profile is temporarily unavailable. Check your connection and try again.")
    } else {
      error("Your Kilo session is not active. Run `kilo account status` for details.")
    }
    exit(1)
    return
  }

  const profile = result.profile
  const balance = "balance" in result ? result.balance : undefined
  const info = payload({
    profile: {
      email: profile.email,
      ...(profile.name == null ? {} : { name: profile.name }),
    },
    balance: balance === undefined ? null : { balance },
    organizationId: null,
  })

  if (args.json) {
    console.log(JSON.stringify(info, null, 2))
    return
  }

  process.stdout.write(format(info) + "\n")
}

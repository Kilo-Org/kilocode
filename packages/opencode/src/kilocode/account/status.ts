import type { ClientContextResult } from "@kilocode/kilo-gateway"
import { AccountError, type Grant } from "./uts"
import type { LocalAccount } from "./local"

const STATUS_CONTEXT_TIMEOUT = 10_000

/**
 * Strip terminal escape sequences and control characters so server-supplied display text cannot
 * inject extra status lines or alter terminal state, while keeping ordinary Unicode intact.
 */
function sanitizeDisplayText(value: string): string {
  return value
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, "")
    .replace(/[\r\n\t\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function organizationName(org: string, context: ClientContextResult | undefined): string | undefined {
  if (!context) return undefined
  if (
    context.state.status === "available" &&
    context.state.lockedOrganizationId === org &&
    context.state.lockedOrganization.status === "available"
  ) {
    const locked = sanitizeDisplayText(context.state.lockedOrganization.name)
    if (locked) return locked
  }
  const raw = context.profile?.organizations?.find((item) => item.id === org)?.name
  if (!raw) return undefined
  return sanitizeDisplayText(raw) || undefined
}

function formatUnselectedStatus(binary: string, context: ClientContextResult | undefined): string {
  const state = context?.state
  if (state?.status === "conflict") {
    return "Signed in to Kilo\nSelected organization: none (multiple organizations restrict this account; contact an organization administrator)"
  }
  if (state?.status === "locked_elsewhere") {
    return "Signed in to Kilo\nSelected organization: none (this account is restricted to an organization not available here)"
  }
  if (state?.status === "available") {
    if (state.lockedOrganizationId) {
      if (state.lockedOrganization.status === "access_blocked") {
        return "Signed in to Kilo\nSelected organization: none (access to the required Kilo organization is blocked)"
      }
      const lockedId = state.lockedOrganizationId
      const lockedName = sanitizeDisplayText(state.lockedOrganization.name)
      const label = lockedName ? `${lockedName} (${lockedId})` : lockedId
      return `Signed in to Kilo\nSelected organization: none (required organization: ${label}; run \`${binary} account select-organization ${lockedId}\`)`
    }
    if (!state.hasPersonalAccount) {
      return `Signed in to Kilo\nSelected organization: none (personal account disabled; run \`${binary} account select-organization <id>\`)`
    }
  }
  return "Signed in to Kilo\nSelected account: Personal"
}

export function formatAccountStatus(input: {
  readonly binary: string
  readonly selectedOrg?: string
  readonly context?: ClientContextResult
}): string {
  const { binary, selectedOrg, context } = input
  if (selectedOrg) {
    const name = organizationName(selectedOrg, context)
    const label = name ? `${name} (${selectedOrg})` : selectedOrg
    return `Signed in to Kilo\nSelected organization: ${label}`
  }
  return formatUnselectedStatus(binary, context)
}

function isDefinitiveAccountFailure(error: unknown): boolean {
  if (!(error instanceof AccountError)) return false
  if (error.reason === "inactive" || error.reason === "account_mismatch") return true
  return error.message.startsWith("Kilo sign-in is inactive") || error.message.startsWith("Unexpected Kilo ")
}

export async function readAccountStatus<TGrant extends Grant>(input: {
  readonly grant: TGrant
  readonly selectedOrg?: string
  readonly binary: string
  readonly checkActive: (grant: TGrant, signal: AbortSignal) => Promise<boolean>
  readonly readContext: (grant: TGrant, signal: AbortSignal) => Promise<ClientContextResult>
  readonly signal: AbortSignal
}): Promise<string> {
  const { grant, selectedOrg, binary, checkActive, readContext, signal } = input
  const inactiveError = () =>
    new AccountError("Kilo sign-in is inactive; run " + binary + " account logout before signing in again", "inactive")
  if (!(await checkActive(grant, signal))) throw inactiveError()
  let context: ClientContextResult | undefined
  try {
    context = await readContext(grant, AbortSignal.any([signal, AbortSignal.timeout(STATUS_CONTEXT_TIMEOUT)]))
  } catch (error) {
    if (signal.aborted) throw error
    if (isDefinitiveAccountFailure(error)) {
      if (error instanceof AccountError && error.reason === "inactive") throw inactiveError()
      throw error
    }
  }
  if (context?.state.status === "unavailable" && context.state.reason === "credential_rejected") {
    throw inactiveError()
  }
  return formatAccountStatus({ binary, selectedOrg, context })
}

export async function runAccountStatus(input: {
  readonly run: LocalAccount
  readonly readVersion: () => string | null
  readonly binary: string
  readonly signal: AbortSignal
}): Promise<number> {
  const { run, readVersion, binary, signal } = input
  // Read the active snapshot under the store lock and release it before network calls so a slow
  // profile read never blocks concurrent logout or organization selection.
  const snapshot = await run(async (store, oauth) => {
    const record = await store.read(signal)
    if (record?.phase === "revoking" || record?.phase === "verifying")
      throw new AccountError(
        "Kilo sign-out is pending; run " + binary + " account logout again",
        "revocation_pending",
      )
    if (record?.phase !== "active") throw new AccountError("Not signed in to the Kilo personal account")
    return {
      grant: record.grant,
      selectedOrg: record.policy?.org,
      version: store.version(),
      oauth,
    }
  })
  const output = await readAccountStatus({
    grant: snapshot.grant,
    selectedOrg: snapshot.selectedOrg,
    binary,
    checkActive: snapshot.oauth.status,
    readContext: snapshot.oauth.organizations,
    signal,
  })
  signal.throwIfAborted()
  if (readVersion() !== snapshot.version) {
    throw new AccountError("The Kilo account changed; run " + binary + " account status again", "account_busy")
  }
  signal.throwIfAborted()
  console.log(output)
  return 0
}

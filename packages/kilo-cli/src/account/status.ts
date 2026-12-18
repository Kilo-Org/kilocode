import { AccountError, type ClientContextResult, type Environment, type Grant } from "./uts"
import { accountMetadata, withAccountStore } from "./store"

const STATUS_CONTEXT_TIMEOUT = 10_000

/**
 * Strip terminal escape sequences, control characters, and Unicode bidi formatting controls so
 * server-supplied display text cannot inject lines, alter terminal state, or reorder adjacent text,
 * while keeping ordinary Unicode intact.
 */
function sanitizeDisplayText(value: string): string {
  return value
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, "")
    .replace(/[\r\n\t\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function formatOrgLabel(id: string, rawName: string | undefined): string {
  const name = rawName ? sanitizeDisplayText(rawName) : ""
  return name ? `${name} (${id})` : id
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

function formatSelectedStatus(
  binary: string,
  selectedOrg: string,
  context: ClientContextResult | undefined,
): string {
  const label = formatOrgLabel(selectedOrg, organizationName(selectedOrg, context))
  const state = context?.state
  if (state?.status === "conflict") {
    return `Signed in to Kilo\nSelected organization: ${label} (multiple organizations restrict this account; contact an organization administrator)`
  }
  if (state?.status === "locked_elsewhere") {
    return `Signed in to Kilo\nSelected organization: ${label} (this account is restricted to an organization not available here)`
  }
  if (state?.status === "available" && state.lockedOrganizationId) {
    if (state.lockedOrganization.status === "access_blocked") {
      return `Signed in to Kilo\nSelected organization: ${label} (access to the required Kilo organization is blocked)`
    }
    if (state.lockedOrganizationId !== selectedOrg) {
      const required = formatOrgLabel(state.lockedOrganizationId, state.lockedOrganization.name)
      return `Signed in to Kilo\nSelected organization: ${label} (required organization: ${required}; run \`${binary} account select-organization ${state.lockedOrganizationId}\`)`
    }
  }
  return `Signed in to Kilo\nSelected organization: ${label}`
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
      const required = formatOrgLabel(state.lockedOrganizationId, state.lockedOrganization.name)
      return `Signed in to Kilo\nSelected organization: none (required organization: ${required}; run \`${binary} account select-organization ${state.lockedOrganizationId}\`)`
    }
    if (!state.hasPersonalAccount) {
      return `Signed in to Kilo\nSelected organization: none (personal account disabled; run \`${binary} account select-organization <id>\`)`
    }
    return "Signed in to Kilo\nSelected account: Personal"
  }
  return "Signed in to Kilo\nSelected organization: none (account context unavailable)"
}

export function formatAccountStatus(input: {
  readonly binary: string
  readonly selectedOrg?: string
  readonly context?: ClientContextResult
}): string {
  const { binary, selectedOrg, context } = input
  if (selectedOrg) return formatSelectedStatus(binary, selectedOrg, context)
  return formatUnselectedStatus(binary, context)
}

function isDefinitiveAccountFailure(error: unknown): boolean {
  if (!(error instanceof AccountError)) return false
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
    new AccountError("Kilo sign-in is inactive; run " + binary + " account logout before signing in again")
  if (!(await checkActive(grant, signal))) throw inactiveError()
  let context: ClientContextResult | undefined
  try {
    context = await readContext(grant, AbortSignal.any([signal, AbortSignal.timeout(STATUS_CONTEXT_TIMEOUT)]))
  } catch (error) {
    if (signal.aborted) throw error
    if (isDefinitiveAccountFailure(error)) {
      if (error instanceof AccountError && error.message.startsWith("Kilo sign-in is inactive")) throw inactiveError()
      throw error
    }
  }
  if (context?.state.status === "unavailable" && context.state.reason === "credential_rejected") {
    if (!(await checkActive(grant, signal))) throw inactiveError()
  }
  return formatAccountStatus({ binary, selectedOrg, context })
}

export async function runAccountStatus(input: {
  readonly dir: string
  readonly env: Environment
  readonly oauth: {
    readonly status: (grant: Grant, signal: AbortSignal) => Promise<boolean>
    readonly clientContext: (grant: Grant, signal: AbortSignal) => Promise<ClientContextResult>
  }
  readonly binary: string
  readonly signal: AbortSignal
}): Promise<number> {
  const { dir, env, oauth, binary, signal } = input
  // Read the active snapshot under the store lock and release it before network calls so a slow
  // profile read never blocks concurrent logout or organization selection.
  const snapshot = await withAccountStore(dir, env, async (store) => {
    const record = await store.read(signal)
    if (record?.phase === "verifying")
      throw new AccountError("A Kilo sign-in is pending revocation; run " + binary + " account logout")
    if (record?.phase === "revoking" || (!record && (await store.metadata()).revoking))
      throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again")
    if (record?.phase !== "active") throw new AccountError("Not signed in to the Kilo personal account")
    const meta = await store.metadata()
    return { grant: record.grant, selectedOrg: record.policy?.org, handle: meta.handle, revoking: meta.revoking }
  })
  const output = await readAccountStatus({
    grant: snapshot.grant,
    selectedOrg: snapshot.selectedOrg,
    binary,
    checkActive: oauth.status,
    readContext: oauth.clientContext,
    signal,
  })
  const current = await accountMetadata(dir, env)
  signal.throwIfAborted()
  if (current.handle !== snapshot.handle || current.revoking !== snapshot.revoking) {
    throw new AccountError("The Kilo account changed; run " + binary + " account status again")
  }
  console.log(output)
  return 0
}

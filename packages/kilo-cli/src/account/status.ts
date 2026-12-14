import { AccountError, type ClientContextResult, type Grant, type PolicyGrant } from "./uts"

const STATUS_CONTEXT_TIMEOUT = 10_000

function organizationName(org: string, context: ClientContextResult | undefined): string | undefined {
  if (!context) return undefined
  if (
    context.state.status === "available" &&
    context.state.lockedOrganizationId === org &&
    context.state.lockedOrganization.status === "available"
  ) {
    const locked = context.state.lockedOrganization.name.trim()
    if (locked) return locked
  }
  const listed = context.profile?.organizations?.find((item) => item.id === org)?.name.trim()
  return listed || undefined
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
  if (context?.state.status === "available" && !context.state.hasPersonalAccount) {
    if (context.state.lockedOrganizationId && context.state.lockedOrganization.status === "access_blocked") {
      return "Signed in to Kilo\nSelected organization: none (access to the required Kilo organization is blocked)"
    }
    const target = context.state.lockedOrganizationId ?? "<id>"
    return `Signed in to Kilo\nSelected organization: none (personal account disabled; run \`${binary} account select-organization ${target}\`)`
  }
  return "Signed in to Kilo\nSelected account: Personal"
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
  if (!(await checkActive(grant, signal))) {
    throw new AccountError("Kilo sign-in is inactive; run " + binary + " account logout before signing in again")
  }
  let context: ClientContextResult | undefined
  try {
    context = await readContext(grant, AbortSignal.any([signal, AbortSignal.timeout(STATUS_CONTEXT_TIMEOUT)]))
  } catch (error) {
    if (signal.aborted) throw error
  }
  return formatAccountStatus({ binary, selectedOrg, context })
}

export async function printAccountStatus(
  active: { readonly grant: Grant; readonly policy?: PolicyGrant },
  binary: string,
  oauth: {
    readonly status: (grant: Grant, signal: AbortSignal) => Promise<boolean>
    readonly clientContext: (grant: Grant, signal: AbortSignal) => Promise<ClientContextResult>
  },
  signal: AbortSignal,
): Promise<number> {
  console.log(
    await readAccountStatus({
      grant: active.grant,
      selectedOrg: active.policy?.org,
      binary,
      checkActive: oauth.status,
      readContext: oauth.clientContext,
      signal,
    }),
  )
  return 0
}

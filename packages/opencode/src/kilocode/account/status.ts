import type { ClientContextResult } from "@kilocode/kilo-gateway"
import { AccountError, type Grant } from "./uts"
import { localAccount, localAccountVersion, type LocalAccount } from "./local"
import { mask, resolveKey, type Resolved } from "../provider/static-key"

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

export function formatOrgLabel(id: string, rawName: string | undefined): string {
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

function formatUnselectedStatus(
  binary: string,
  context: ClientContextResult | undefined,
  organizationRequired?: boolean,
): string {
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
    if (organizationRequired) {
      return `Signed in to Kilo\nSelected organization: none (organization authorization required; run \`${binary} account personal\` or \`${binary} account select-organization <id>\`)`
    }
    return "Signed in to Kilo\nSelected account: Personal"
  }
  return "Signed in to Kilo\nSelected organization: none (account context unavailable)"
}

export function formatAccountStatus(input: {
  readonly binary: string
  readonly selectedOrg?: string
  readonly organizationRequired?: boolean
  readonly context?: ClientContextResult
}): string {
  const { binary, selectedOrg, organizationRequired, context } = input
  if (selectedOrg) return formatSelectedStatus(binary, selectedOrg, context)
  return formatUnselectedStatus(binary, context, organizationRequired)
}

/**
 * The lines `account status` prints first when KILO_API_KEY is the active credential. `email` is the signed-in
 * account that the key takes precedence over: undefined when there is none, null when its email is unknown.
 */
export function formatKeyStatus(key: Extract<Resolved, { kind: "key" | "proxy" }>, email?: string | null) {
  const using =
    key.kind === "key"
      ? `Using: Kilo API key from KILO_API_KEY (${mask(key.value)}, ${key.type})`
      : `Using: KILO_API_KEY with a custom Kilo endpoint (${URL.parse(key.base)?.host ?? "unknown"})`
  if (email === undefined) return using
  const account = email ? ` ${sanitizeDisplayText(email)}` : ""
  return `${using}\nNot in use: signed-in account${account} (KILO_API_KEY takes precedence)`
}

function isDefinitiveAccountFailure(error: unknown): boolean {
  if (!(error instanceof AccountError)) return false
  if (error.reason === "inactive" || error.reason === "account_mismatch") return true
  return error.message.startsWith("Kilo sign-in is inactive") || error.message.startsWith("Unexpected Kilo ")
}

export async function readAccountStatus<TGrant extends Grant>(input: {
  readonly grant: TGrant
  readonly selectedOrg?: string
  readonly organizationRequired?: boolean
  readonly binary: string
  readonly checkActive: (grant: TGrant, signal: AbortSignal) => Promise<boolean>
  readonly readContext: (grant: TGrant, signal: AbortSignal) => Promise<ClientContextResult>
  readonly signal: AbortSignal
  readonly key?: Extract<Resolved, { kind: "key" | "proxy" }>
}): Promise<string> {
  const { grant, selectedOrg, organizationRequired, binary, checkActive, readContext, signal } = input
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
    if (!(await checkActive(grant, signal))) throw inactiveError()
  }
  const status = formatAccountStatus({ binary, selectedOrg, organizationRequired, context })
  if (!input.key) return status
  return formatKeyStatus(input.key, context?.profile?.email ?? null) + "\n" + status
}

export type LocalManagedAccountSummary =
  | { state: "active"; organizationId?: string; organizationRequired?: boolean }
  | { state: "revoking" }

/**
 * The managed account this machine holds, read from the local store only: no issuer call, and no credential leaves
 * this function. Undefined when signed out or when the store cannot be read.
 */
export async function readLocalManagedAccountSummary(
  signal?: AbortSignal,
): Promise<LocalManagedAccountSummary | undefined> {
  try {
    // A missing store is signed out; never create one just to list credentials.
    if (localAccountVersion() === null) return undefined
    return await localAccount(async (store): Promise<LocalManagedAccountSummary | undefined> => {
      const record = await store.read(signal)
      if (record?.phase === "active") {
        if (record.policy) return { state: "active", organizationId: record.policy.org }
        if (record.organizationRequired) return { state: "active", organizationRequired: true }
        return { state: "active" }
      }
      if (record?.phase === "revoking" || record?.phase === "verifying") return { state: "revoking" }
      return undefined
    })
  } catch {
    return undefined
  }
}

export async function runAccountStatus(input: {
  readonly run: LocalAccount
  readonly readVersion: () => string | null
  readonly binary: string
  readonly signal: AbortSignal
}): Promise<number> {
  const { run, readVersion, binary, signal } = input
  const resolved = resolveKey()
  const key = resolved.kind === "key" || resolved.kind === "proxy" ? resolved : undefined
  // A key run needs no managed login; never create an account store just to report that there is none.
  if (key && readVersion() === null) {
    console.log(formatKeyStatus(key))
    return 0
  }
  // Read the active snapshot under the store lock and release it before network calls so a slow
  // profile read never blocks concurrent logout or organization selection.
  const snapshot = await run(async (store, oauth) => {
    const record = await store.read(signal)
    if (record?.phase === "revoking" || record?.phase === "verifying")
      throw new AccountError("Kilo sign-out is pending; run " + binary + " account logout again", "revocation_pending")
    if (record?.phase !== "active") {
      if (key) return undefined
      throw new AccountError("Not signed in to the Kilo personal account")
    }
    return {
      grant: record.grant,
      selectedOrg: record.policy?.org,
      organizationRequired: Boolean(record.organizationRequired && !record.policy),
      version: store.version(),
      oauth,
    }
  })
  if (!snapshot) {
    // Only reachable with a key: without one, a missing login throws above.
    if (key) console.log(formatKeyStatus(key))
    return 0
  }
  const output = await readAccountStatus({
    grant: snapshot.grant,
    selectedOrg: snapshot.selectedOrg,
    organizationRequired: snapshot.organizationRequired,
    binary,
    checkActive: snapshot.oauth.status,
    readContext: snapshot.oauth.organizations,
    signal,
    key,
  })
  signal.throwIfAborted()
  if (readVersion() !== snapshot.version) {
    throw new AccountError("The Kilo account changed; run " + binary + " account status again", "account_busy")
  }
  signal.throwIfAborted()
  console.log(output)
  return 0
}

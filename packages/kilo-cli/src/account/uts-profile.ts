import { z } from "zod"
import { AccountError } from "./uts-endpoints"
import { OAuthError, checked, json } from "./uts-transport"

const Profile = z.object({
  user: z.object({ id: z.string(), email: z.string(), name: z.string().nullable() }),
})
const Balance = z.object({ balance: z.number(), isDepleted: z.boolean() })

class OrgBalanceMismatch extends Error {}

type Grant = { sub: string; sid: string; refresh: string; key: string }
type Policy = Grant & { org: string; silent?: boolean }
type Mint = { access: string; refresh: string; sub: string; sid: string; expiresAt: number }
type Org = { id: string; param: boolean }

export type ProfileDeps = {
  profile: string
  timeout: number
  send: (url: string, init: RequestInit) => Promise<Response>
  token: (
    grant: Grant,
    path: "" | "/balance" | "org-balance",
    signal: AbortSignal,
    org?: Org,
  ) => Promise<Mint>
  evict: (grant: Grant, org: string, token: Mint) => void
}

// The pinned profile receiver reads: the personal profile and balance, plus the org-scoped balance read. The
// mint cache stays in the client, so a destination token arrives through `token` and a refused org token
// leaves through `evict`; this module owns only the receiver calls and their fallback to the personal read.
export function createProfileReads(deps: ProfileDeps) {
  async function receive(
    grant: Grant,
    path: "" | "/balance",
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
  ) {
    const token = await deps.token(grant, path, signal)
    if (token.refresh !== grant.refresh || token.sub !== grant.sub || token.sid !== grant.sid)
      throw new AccountError("Unexpected Kilo grant binding")
    await beforeSend?.()
    const response = await deps.send(deps.profile + path, {
      headers: { Authorization: "Bearer " + token.access },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(deps.timeout)]),
    })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404)
        throw new AccountError("Kilo personal receiver does not accept UTS")
      throw new AccountError("Kilo profile request failed (HTTP " + response.status + ")")
    }
    return { body: await json(response), expiresAt: token.expiresAt }
  }

  async function profileSession(grant: Grant, signal: AbortSignal, beforeSend?: () => void | Promise<void>) {
    const { body, expiresAt } = await receive(grant, "", signal, beforeSend)
    const { id, email, name } = checked(Profile, body).user
    if (id !== grant.sub) throw new AccountError("Unexpected Kilo profile identity")
    return { profile: { email, name }, expiresAt }
  }

  async function profile(grant: Grant, signal: AbortSignal) {
    return (await profileSession(grant, signal)).profile
  }

  async function balance(
    grant: Grant,
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
    policy?: Policy,
  ) {
    if (policy) {
      const value = await orgBalance(grant, policy, signal, beforeSend).catch((error: unknown) => {
        if (signal.aborted) throw error
        if (error instanceof OAuthError) {
          if (
            error.status === 401 ||
            error.status === 403 ||
            error.code === "invalid_scope" ||
            error.code === "interaction_required" ||
            error.code === "invalid_request" ||
            error.code === "invalid_target" ||
            error.code === "access_denied" ||
            error.code === "invalid_grant"
          )
            return undefined
          throw error
        }
        if (error instanceof OrgBalanceMismatch) return undefined
        if (error instanceof AccountError && error.message.startsWith("Unexpected Kilo")) return undefined
        throw error
      })
      if (value) return value
    }
    const { body } = await receive(grant, "/balance", signal, beforeSend)
    return { ...checked(Balance, body), scope: "personal" as const }
  }

  async function orgBalance(
    grant: Grant,
    policy: Policy,
    signal: AbortSignal,
    beforeSend?: () => void | Promise<void>,
  ) {
    const shared = policy.silent ?? policy.refresh === grant.refresh
    const source = shared ? grant : policy
    const org = { id: policy.org, param: shared }
    const token = await deps.token(source, "org-balance", signal, org)
    if (token.refresh !== source.refresh || token.sub !== source.sub || token.sid !== source.sid)
      throw new OrgBalanceMismatch("Unexpected Kilo grant binding")
    await beforeSend?.()
    const response = await deps.send(
      deps.profile + "/balance?organizationId=" + encodeURIComponent(policy.org),
      {
        headers: { Authorization: "Bearer " + token.access },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(deps.timeout)]),
      },
    )
    if (response.status === 401 || response.status === 403) {
      deps.evict(source, policy.org, token)
      void response.body?.cancel().catch(() => undefined)
      return undefined
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new AccountError("Kilo profile request failed (HTTP " + response.status + ")")
    }
    return { ...checked(Balance, await json(response)), scope: "organization" as const }
  }

  return { profile, profileSession, balance }
}

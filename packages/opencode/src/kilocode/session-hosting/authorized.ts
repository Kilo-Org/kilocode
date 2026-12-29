import { Effect } from "effect"
import { markPersonal } from "./tenant-binding"
import type { Attachment, HostedSessionID, Provider } from "./types"

export type AuthorizedTenant = {
  readonly organization: string | null
  readonly expiresAt: number
  readonly check?: () => void
}

const bound = (id: HostedSessionID, attachment: Attachment): AuthorizedTenant | undefined => {
  if (attachment.session.providerID !== id.providerID || attachment.session.sessionID !== id.sessionID) return undefined
  if (attachment.organizationID !== undefined && attachment.organizationID.length === 0) return undefined
  return {
    organization: attachment.organizationID?.toLowerCase() ?? null,
    expiresAt: attachment.expiresAt,
  }
}

export const readAuthorizedTenant = Effect.fn("SessionHost.readAuthorizedTenant")(function* (
  providers: readonly Provider[],
  sessionID: string,
) {
  const provider = providers.find((item) => item.default === true) ?? providers.at(0)
  if (!provider) return undefined
  const id: HostedSessionID = { providerID: provider.id, sessionID }
  const attempt = (personal: boolean) => {
    const input = personal ? markPersonal({ id: { ...id } }) : { id }
    return provider.attach(input).pipe(
      Effect.map((attachment) => bound(id, attachment)),
      Effect.catch(() => Effect.succeed(undefined)),
    )
  }
  const active = yield* attempt(false)
  if (active) return active
  return yield* attempt(true)
})

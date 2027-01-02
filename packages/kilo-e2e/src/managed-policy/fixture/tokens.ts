import type { FixtureState, Grant } from "./state"

export function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

export function isExpired(expiresAt: number | undefined) {
  return expiresAt === undefined || expiresAt <= nowSeconds()
}

export function revokeAccessToken(state: FixtureState, token: string) {
  state.accessTokens.delete(token)
  state.accessExpiry.delete(token)
  state.tokenScopes.delete(token)
}

export function revokeGrant(state: FixtureState, refresh: string) {
  const grant = state.grants.get(refresh)
  state.grants.delete(refresh)
  state.grantExpiry.delete(refresh)
  if (!grant) return
  for (const [token, entry] of state.accessTokens) {
    if (entry.sid === grant.sid) revokeAccessToken(state, token)
  }
}

export function lookupAccessToken(state: FixtureState, token: string): Grant | undefined {
  const grant = state.accessTokens.get(token)
  if (!grant) return undefined
  if (isExpired(state.accessExpiry.get(token))) {
    revokeAccessToken(state, token)
    return undefined
  }
  return grant
}

export function expireCredentials(state: FixtureState) {
  const expired = nowSeconds() - 1
  for (const token of state.grantExpiry.keys()) state.grantExpiry.set(token, expired)
  for (const token of state.accessExpiry.keys()) state.accessExpiry.set(token, expired)
  for (const [code, entry] of state.devices) state.devices.set(code, { ...entry, expiresAt: expired })
  for (const [code, entry] of state.authorizationCodes) state.authorizationCodes.set(code, { ...entry, expiresAt: expired })
}

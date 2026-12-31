import { randomBytes, randomUUID } from "node:crypto"
import { gatewayScope, policyScope, profileScope, sessionReadScope } from "./scopes"
import type { FixtureState, Grant } from "./state"

function audienceFor(scope: string | undefined) {
  if (scope?.startsWith("session-ingest:")) return "session-ingest"
  if (scope === gatewayScope) return "kilo-gateway"
  return "kilo-api"
}

export function startIssuerServer(state: FixtureState) {
  let issuer = ""

  const access = (grant: Grant, scope = grant.org ? policyScope : profileScope) => {
    const audience = audienceFor(scope)
    const token =
      "eyJ9." +
      Buffer.from(
        JSON.stringify({
          iss: issuer,
          env: "development",
          client_id: "kilo-cli",
          sub: grant.sub,
          sid: grant.sid,
          aud: audience,
          scope,
          ...(grant.org ? { org: grant.org } : {}),
          exp: Math.floor(Date.now() / 1000) + 600,
        }),
      ).toString("base64url") +
      ".c2ln"
    state.accessTokens.set(token, grant)
    if (scope) state.tokenScopes.set(token, scope)
    const result = { access_token: token, expires_in: 600, token_type: "Bearer", scope }
    return { ...result, issued_tokens: [{ ...result, audience }] }
  }

  const grantResponse = (org?: string) => {
    state.subject ||= `managed-policy-${randomUUID()}`
    const grant: Grant = { sub: state.subject, sid: randomUUID(), ...(org ? { org } : {}) }
    const refresh =
      "kilo_rt_" +
      Buffer.from(grant.sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    state.grants.set(refresh, grant)
    return Response.json({ ...access(grant), refresh_token: refresh, refresh_token_expires_in: 2_592_000 })
  }

  const deviceAuthorization = (form: URLSearchParams) => {
    const code = `device_${randomUUID()}`
    state.devices.set(code, { org: form.get("org") ?? undefined })
    return Response.json({
      device_code: code,
      user_code: "BCDF-GHJK",
      verification_uri: `${issuer}/device`,
      interval: 1,
      expires_in: 60,
    })
  }

  const introspect = (form: URLSearchParams) => {
    const grant = state.grants.get(form.get("token") ?? "")
    if (!grant) return Response.json({ active: false })
    return Response.json({
      active: true,
      iss: issuer,
      client_id: "kilo-cli",
      token_type: "refresh_token",
      scope: `${profileScope} ${gatewayScope} session-ingest:live.connect session-ingest:sessions.write ${sessionReadScope}`,
      sub: grant.sub,
      sid: grant.sid,
      exp: Math.floor(Date.now() / 1000) + 600,
    })
  }

  const token = (form: URLSearchParams) => {
    const grantType = form.get("grant_type")
    if (grantType === "urn:ietf:params:oauth:grant-type:device_code") {
      const pending = state.devices.get(form.get("device_code") ?? "")
      if (!pending) return Response.json({ error: "invalid_grant" }, { status: 400 })
      return grantResponse(pending.org)
    }
    if (grantType === "authorization_code") {
      const pending = state.authorizationCodes.get(form.get("code") ?? "")
      if (!pending) return Response.json({ error: "invalid_grant" }, { status: 400 })
      state.authorizationCodes.delete(form.get("code") ?? "")
      return grantResponse(pending.org)
    }
    const grant = state.grants.get(form.get("refresh_token") ?? "")
    if (!grant) return Response.json({ error: "invalid_grant" }, { status: 400 })
    const scope = form.get("scope") ?? undefined
    if (!grant.org && scope === policyScope) {
      return Response.json({ error: "invalid_scope" }, { status: 400 })
    }
    return Response.json(access(grant, scope))
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      const form = new URLSearchParams(await request.text())
      if (path === "/device_authorization") return deviceAuthorization(form)
      if (path === "/introspect") return introspect(form)
      if (path === "/revoke") return new Response(null, { status: 200 })
      if (path !== "/token") return new Response("Not found", { status: 404 })
      return token(form)
    },
  })
  issuer = `http://127.0.0.1:${server.port}`
  return { server, issuer: () => issuer }
}

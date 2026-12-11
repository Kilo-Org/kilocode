---
title: "OAuth 2.1 for third-party apps"
description: "Connect a third-party app to the Kilo AI Gateway on behalf of a user with OAuth 2.1, PKCE, Client ID Metadata Documents, and the device code flow."
---

# OAuth 2.1 for third-party apps

This guide is for an external app that acts for a user's Kilo account and calls the Kilo AI Gateway. Instead of asking the user to create and paste an API key, your app sends the user through an OAuth 2.1 authorization flow and receives short-lived access tokens.

There is nothing to register. There is no client secret, no dynamic client registration, and no app review step. Your `client_id` is the HTTPS URL of a JSON file you host, called a Client ID Metadata Document (CIMD). Kilo fetches that file when a user starts the flow.

## Flow at a glance

1. Host a Client ID Metadata Document at a stable HTTPS URL and use that URL as your `client_id`.
2. Send the user's browser to the authorization endpoint with PKCE (`S256`), your scope, and your resource indicator.
3. The user signs in to Kilo and approves your app, choosing a personal or organization account.
4. Kilo redirects back to your `redirect_uri` with a single-use `code`, plus `state` and `iss`.
5. Exchange the code at the token endpoint for an access token and a rotating refresh token.
6. Call the AI Gateway with `Authorization: Bearer <access_token>`.
7. Refresh before the access token expires. Refresh tokens rotate on every use.
8. Revoke the refresh token when the user disconnects.

Apps that cannot open a browser, such as CLIs and headless apps, use the [device code flow](#device-code-flow-for-clis-and-headless-apps) instead.

Browser single-page apps can call the discovery, token, revocation, introspection, device authorization, and JWKS endpoints, and the public AI Gateway routes, directly from the browser. Those routes return `Access-Control-Allow-Origin: *` and answer CORS preflight requests. You do not need a proxy solely to satisfy CORS.

{% callout type="note" %}
All endpoints in this guide are production endpoints. Send every URL exactly as written.
{% /callout %}

## Discovery endpoints

| Document | URL |
|---|---|
| Authorization server metadata (RFC 8414) | `https://uts.kiloapps.io/.well-known/oauth-authorization-server` |
| AI Gateway protected resource metadata (RFC 9728) | `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource` |
| Signing keys (JWKS) | `https://uts-feed.kiloapps.io/.well-known/jwks.json` |
| User consent management | `https://uts.kiloapps.io/signin/apps` |

The authorization server metadata reports:

| Field | Value |
|---|---|
| `issuer` | `https://uts.kiloapps.io` |
| `authorization_endpoint` | `https://uts.kiloapps.io/authorize` |
| `token_endpoint` | `https://uts.kiloapps.io/token` |
| `revocation_endpoint` | `https://uts.kiloapps.io/revoke` |
| `introspection_endpoint` | `https://uts.kiloapps.io/introspect` |
| `device_authorization_endpoint` | `https://uts.kiloapps.io/device_authorization` |
| `response_types_supported` | `["code"]` |
| `code_challenge_methods_supported` | `["S256"]` |
| `token_endpoint_auth_methods_supported` | `["none", "private_key_jwt"]` |
| `client_id_metadata_document_supported` | `true` |
| `authorization_response_iss_parameter_supported` | `true` |

`private_key_jwt` belongs to Kilo's own web client. Your app is a public client and uses `none`.

{% callout type="warning" %}
The authorization server metadata does not advertise `dpop_signing_alg_values_supported`. Third-party clients must not send a `DPoP` header or a `dpop_jkt` parameter. A request that carries either is refused.
{% /callout %}

The AI Gateway metadata names the resource and its authorization server:

```json
{
  "resource": "https://ai-gateway.kilo.ai",
  "authorization_servers": ["https://uts.kiloapps.io"],
  "scopes_supported": ["kilo-gateway:inference", "kilo-gateway:profile.read"],
  "bearer_methods_supported": ["header"]
}
```

Each supported endpoint also has its own metadata document at the same path with the endpoint path appended. For example, `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource/api/v1/profile` advertises only `kilo-gateway:profile.read`. When an inference request reaches the gateway without an `Authorization` header, the `401` response carries `WWW-Authenticate: Bearer resource_metadata="<that URL>"`, so a client can discover the flow from a refused call alone.

## Scopes and resource

| Scope | What it allows |
|---|---|
| `kilo-gateway:inference` | Run AI Gateway inference for the consented account or organization. |
| `kilo-gateway:profile.read` | Read the consented account or organization profile and balance. Optional and read-only. |

The `kilo-gateway:inference` scope covers these endpoints:

| Path | Use |
|---|---|
| `/api/v1/chat/completions` | OpenAI-compatible chat completions |
| `/api/v1/responses` | OpenAI-compatible responses |
| `/api/v1/messages` | Anthropic-compatible messages |
| `/api/v1/embeddings` | Embeddings |
| `/api/v1/audio/transcriptions` | Audio transcription |
| `/api/v1/fim/completions` | Fill-in-the-middle completions |
| `/api/v1/systemone` | System One decisions |
| `GET /api/v1/models` | List models available to the consented account or organization |

Send the resource indicator `https://ai-gateway.kilo.ai` as the `resource` parameter. The exact endpoint URL, such as `https://ai-gateway.kilo.ai/api/v1/chat/completions`, is also accepted. Any other value, or a scope the resource does not belong to, is refused with `invalid_target`.

### Multiple scopes and issued tokens

UTS mints one JWT per scope. The token response lists every token in `issued_tokens[]`, sorted alphabetically by scope.

When you request `scope=kilo-gateway:inference kilo-gateway:profile.read`, the top-level `access_token` is the `kilo-gateway:inference` token, and `issued_tokens` contains both tokens. Match the entry by its `scope` value when you call an endpoint that needs a specific scope, such as `/api/v1/profile`.

## Publish a Client ID Metadata Document

Host a JSON document at a stable HTTPS URL and use that exact URL as your `client_id`. For example, host at `https://app.example.com/oauth/client.json` and send that URL as `client_id`.

```json
{
  "client_id": "https://app.example.com/oauth/client.json",
  "client_name": "Example Assistant",
  "redirect_uris": ["https://app.example.com/oauth/callback"],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
```

Kilo reads these members:

| Member | Required | Rules |
|---|---|---|
| `client_id` | Yes | The exact URL of this document. A mismatch refuses the client. |
| `client_name` | Yes | 1 to 200 characters of plain text. Shown on the consent screen. |
| `redirect_uris` | Required for the authorization code flow | Up to 32 exact canonical URIs, each at most 2048 characters. |
| `grant_types` | No | `authorization_code`, `refresh_token`, or `urn:ietf:params:oauth:grant-type:device_code`. When omitted, `authorization_code` is assumed. |
| `response_types` | No | If present, exactly `["code"]`. |
| `token_endpoint_auth_method` | No | If present, exactly `"none"`. |

A document that carries `client_secret` or `client_secret_expires_at` is refused. This server does not issue shared secrets.

### Redirect URI rules

Every entry is matched as an exact string, so register the exact URL your app sends. The value must be in canonical form: no fragment, no user info, and exactly the serialized URL.

| Kind | Accepted form |
|---|---|
| HTTPS | Any exact `https://` URL, for example `https://app.example.com/oauth/callback`. |
| Loopback | `http://127.0.0.1:<port>/...` or `http://localhost:<port>/...`. `[::1]` is refused. |
| Native app scheme | A private-use custom scheme, such as `com.example.app:/oauth/callback` or `myapp://callback`. |

Refused schemes include `javascript:`, `data:`, `file:`, `blob:`, `about:`, `vbscript:`, `filesystem:`, `ftp:`, `ws:`, `wss:`, and `mailto:`.

### Hosting rules

Kilo validates the URL before any fetch:

| Rule | Detail |
|---|---|
| Scheme | `https` only. |
| Port | None. A URL naming a port is refused. |
| Path | Required and non-root. No query and no fragment. |
| User info | None. |
| Host | A public DNS name with at least two labels. No IP address, no `localhost`, and no `.local`, `.internal`, `.localhost`, or `.home.arpa` name. |
| Canonical form | The URL must serialize to exactly the string you use as `client_id`. |
| Length | At most 2048 characters. |

The response must also satisfy these rules:

| Rule | Detail |
|---|---|
| Status | `200`. Kilo does not follow redirects. |
| Content type | `application/json` or any `application/*+json` type. |
| Size | At most 8 KiB of body. |
| Time | The whole request must finish within 5 seconds. |

### Caching and failure behavior

Kilo caches the document according to your `Cache-Control` header. `max-age` is clamped to 300 seconds (5 minutes) minimum and 86400 seconds (24 hours) maximum. `no-store` and `no-cache` cache for 300 seconds. When you send no header, Kilo caches for 3600 seconds (1 hour) by default. Send `Cache-Control: max-age=300` while you change redirect URIs, and a longer value in steady state. A strong `ETag` lets Kilo revalidate with a conditional request.

A document change never breaks existing grants. A new redirect URI takes effect only after the cached copy expires or revalidates.

Kilo fetches the document on the user's authorization request, so a broken document shows up as a failed sign-in attempt:

| Situation | Result |
|---|---|
| Document missing, not JSON, too large, invalid, or naming another `client_id` | `401 invalid_client` with an actionable `error_description`. |
| Document host answers `5xx`, `429`, `408`, times out, or the connection fails | `503 temporarily_unavailable` with `Retry-After`, plus an `error_description`. |
| Document host redirects | `401 invalid_client`. Redirects are never followed. |

Failed fetches are cached negatively for 60 seconds, doubling up to 1 hour after consecutive failures. The remembered refusal is served for the whole window, including on `/authorize` and `/device_authorization` responses. Plan for a retry right after you fix a document to see the remembered refusal briefly.

## Authorization code flow with PKCE

Send the user's browser to:

```text
GET https://uts.kiloapps.io/authorize
```

| Parameter | Required | Value |
|---|---|---|
| `response_type` | Yes | `code` |
| `client_id` | Yes | Your Client ID Metadata Document URL, exactly as published. |
| `redirect_uri` | Yes | One of the URIs in your document, exactly. |
| `scope` | Yes | `kilo-gateway:inference`, optionally plus `kilo-gateway:profile.read`. |
| `resource` | Recommended | `https://ai-gateway.kilo.ai` |
| `code_challenge` | Yes | `BASE64URL(SHA256(ASCII(code_verifier)))`, 43 characters. |
| `code_challenge_method` | Yes | `S256` |
| `state` | Recommended | A fresh unpredictable value per attempt, at most 1024 characters. |
| `org` | No | A Kilo organization UUID to preselect on the consent screen. |

Generate a fresh `code_verifier` of 43 to 128 characters from `[A-Za-z0-9._~-]` for each attempt. Store the verifier and `state` as one pair per attempt. Do not send `dpop_jkt`, a `DPoP` header, `client_secret`, or any other client authentication.

### What the user sees

After signing in to Kilo, the user sees a consent page showing your `client_name`, the metadata URL, the exact `redirect_uri`, the organization, and one checkbox per scope. Consent is remembered per account, app, organization, and scope set. A later request with the same client, organization, and scopes completes without showing the page again.

The organization picker preselects the organization of the user's most recent active consent for your app. The `org` parameter only decides the preselection when the account holds no active organization consent for your app, and the user can always change the selection. Treat `org` as a hint, not as a binding request. When your app needs a specific organization, read the issued token's `org` claim.

Approving is a sensitive action. A plain `Allow` completes the request without another passkey check when the browser sign-in is less than 10 minutes old, when this browser session already passed a passkey step-up in the last 10 minutes, or when the approved organization already holds an active consent for your app with the exact requested scope set. Otherwise the page labels its button `Allow with passkey` and runs the passkey check. When the browser sign-in is more than 10 minutes old and no recent step-up exists, the user must pass that check or sign in again.

For loopback and custom-scheme callbacks, Kilo shows a "Continue to the app" confirmation page when it reuses an existing consent. The hand-off completes only when the user submits that page. This stops a page load, an image, or a link from silently delivering a code to a local listener or scheme handler. It does not prove which local app owns the port or scheme. PKCE and your `state` check bind the code to your app.

## Verify the callback

Kilo redirects to your `redirect_uri` with these parameters:

| Parameter | Meaning |
|---|---|
| `code` | The single-use authorization code. It lives for 60 seconds. |
| `state` | Your `state`, unchanged. Compare it with the stored value, reject a mismatch, and consume the pair so the callback cannot be replayed. |
| `iss` | `https://uts.kiloapps.io`. Reject the callback when it differs. |

A denial or a post-consent error arrives as `error` and `error_description` instead of `code`, plus `state` and `iss`.

## Exchange the code for tokens

```text
POST https://uts.kiloapps.io/token
Content-Type: application/x-www-form-urlencoded
```

| Form field | Required | Value |
|---|---|---|
| `grant_type` | Yes | `authorization_code` |
| `client_id` | Yes | Your Client ID Metadata Document URL. |
| `code` | Yes | The `code` from the callback. |
| `redirect_uri` | Yes | Exactly the URI you sent to `/authorize`. |
| `code_verifier` | Yes | The verifier behind your `code_challenge`. |

Send no `Authorization` header, no client secret, and no `DPoP` header. A third-party token request that carries `DPoP` is refused with `400 invalid_request`.

A successful exchange answers `200` with `Cache-Control: no-store`:

```json
{
  "access_token": "eyJhbGciOiJFZERTQSIsInR5cCI6ImF0K2p3dCIsImtpZCI6Ii4uLiJ9...",
  "token_type": "Bearer",
  "expires_in": 600,
  "scope": "kilo-gateway:inference",
  "issued_tokens": [
    {
      "access_token": "eyJhbGciOiJFZERTQSIsInR5cCI6ImF0K2p3dCIsImtpZCI6Ii4uLiJ9...",
      "token_type": "Bearer",
      "expires_in": 600,
      "audience": "kilo-gateway",
      "scope": "kilo-gateway:inference"
    }
  ],
  "refresh_token": "0Yb1m...R4kQ",
  "refresh_token_expires_in": 2592000
}
```

The top-level members describe the first token in `issued_tokens`. With both scopes requested, `issued_tokens` holds the inference token and the profile token, sorted alphabetically by scope. `refresh_token` and `refresh_token_expires_in` are always present on a code exchange.

{% callout type="danger" %}
The authorization code is strictly single use. Redeeming it twice, even with the same verifier after a lost response, revokes the whole grant family. Do not retry a code exchange. When you never received the response, send the user through authorization again.
{% /callout %}

## Refresh tokens

```text
POST https://uts.kiloapps.io/token
Content-Type: application/x-www-form-urlencoded
```

Send `grant_type=refresh_token`, your `client_id`, and the current `refresh_token`. You can send a `scope` that is a subset of the granted scopes to narrow a grant. You can never widen it.

| Credential | Lifetime |
|---|---|
| Authorization code | 60 seconds, single use |
| Access token | 10 minutes (600 seconds) |
| Refresh token idle lifetime | 30 days, renewed by each rotation |
| Grant family hard maximum | 90 days from the first authorization |

Refresh early enough on a timer, or refresh once on the first `401`. Never do both at once without the lock described below.

### Rotation rules your backend must implement

{% callout type="danger" %}
Refresh tokens rotate on every refresh. The old value is retired when UTS produces the response, not when your app receives it. Presenting a retired refresh token, including a retry of a refresh whose response you lost, revokes the entire grant family and forces the user to re-authorize.
{% /callout %}

1. Serialize refreshes per user. Hold a lock or mutex keyed by the connected account while a refresh runs, and have other requests wait for the result. Two concurrent refreshes with the same token guarantee a revoked family.
2. Persist the new refresh token atomically before you use the new access token. Write the rotated value in one transaction. Treat that write as the commit point.
3. Never retry a `/token` request after a lost response, and never reuse a retired refresh token. Re-authorize the user instead.
4. Treat every `400 invalid_grant` the same way: stop refreshing, delete the stored tokens, and ask the user to reconnect. Do not retry.

If a post-commit signing error happens after UTS commits a rotation, UTS returns `400 invalid_grant` rather than a retryable `503`. That response tells your client to re-authorize instead of replaying the retired refresh token. A `503` from the token endpoint still does not make a retry safe, because the store can commit before the response is signed. Do not retry `authorization_code` or `refresh_token` grant requests on `503`. Re-authorize the user instead.

## Call the AI Gateway

{% tabs %}
{% tab label="cURL" %}

```bash
curl -sS https://ai-gateway.kilo.ai/api/v1/chat/completions \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"<model-id>","messages":[{"role":"user","content":"Hello"}]}'
```

{% /tab %}
{% tab label="TypeScript" %}

```typescript
const response = await fetch("https://ai-gateway.kilo.ai/api/v1/chat/completions", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    model: "<model-id>",
    messages: [{ role: "user", content: "Hello" }],
  }),
})
```

{% /tab %}
{% /tabs %}

### Organization binding

The organization the user approved on the consent screen is bound in the token's `org` claim. The gateway bills that organization. A personal approval binds none.

Send no `X-KiloCode-OrganizationId` header, or send exactly the bound organization ID. A header that names another organization, or any organization on a personal token, returns `403 org_mismatch`. The gateway re-reads membership and SSO policy on every request, so a token that was valid at issue can stop working later.

### Read profile and balance

Request the optional `kilo-gateway:profile.read` scope, then call the profile endpoint with the token whose `scope` is `kilo-gateway:profile.read` in `issued_tokens[]`:

```bash
curl -sS https://ai-gateway.kilo.ai/api/v1/profile \
  -H "Authorization: Bearer $PROFILE_ACCESS_TOKEN"
```

The response is strictly scoped to the consented account and organization:

```json
{
  "account": { "id": "...", "name": "...", "email": "..." },
  "organization": { "id": "...", "name": "..." },
  "balance": { "credits": 0, "isDepleted": false }
}
```

`organization` is `null` for a personal approval. The response carries `Cache-Control: private, no-store`.

### Gateway error handling

Branch on the HTTP status, then read `error_type` and, where present, `error.code`. The gateway has no single error envelope.

| Status | Meaning | Client action |
|---|---|---|
| `401` | The token is missing, malformed, expired, or revoked. | Refresh once under your per-user lock, then retry the gateway call. A `401` with no `Authorization` header on a paid model only occurs when no credential was sent. |
| `403` | Organization mismatch, SSO required, or a blocked account. | Stop. Do not retry with a different organization header unless it exactly matches the token binding. |
| `429` | Rate limit. | Honor `x-should-retry`: back off and retry when it allows retry, and do not retry when `x-should-retry: false`. Honor `Retry-After` when present. |
| `503` | Account check or upstream service temporarily unavailable. | Honor `Retry-After` when present, otherwise back off. This applies to gateway calls, not to `/token` grant retries. |

## Minimal working reference script

This zero-dependency Node example uses only built-in `crypto`, `http`, and `fetch`. Register `http://127.0.0.1:8787/callback` in your Client ID Metadata Document before you run it. Replace `CLIENT_ID` with your document URL.

```typescript
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"

const CLIENT_ID = "https://app.example.com/oauth/client.json"
const REDIRECT_URI = "http://127.0.0.1:8787/callback"
const ISSUER = "https://uts.kiloapps.io"
const GATEWAY = "https://ai-gateway.kilo.ai"

const verifier = randomBytes(48).toString("base64url")
const challenge = createHash("sha256").update(verifier).digest("base64url")
const state = randomBytes(24).toString("base64url")

async function tokenRequest(fields: Record<string, string>) {
  const response = await fetch(`${ISSUER}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(`token ${response.status}: ${JSON.stringify(body)}`)
  return body
}

const { code } = await new Promise<{ code: string }>((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1:8787")
    if (url.pathname !== "/callback") return res.writeHead(404).end()
    const error = url.searchParams.get("error")
    const code = url.searchParams.get("code")
    if (url.searchParams.get("state") !== state || url.searchParams.get("iss") !== ISSUER) {
      reject(new Error("callback state/iss mismatch"))
    } else if (error) {
      reject(new Error(`authorization failed: ${error}`))
    } else if (!code) {
      reject(new Error("callback missing code"))
    } else {
      resolve({ code })
    }
    res.writeHead(200, { "Content-Type": "text/plain" }).end("You can close this tab.")
    server.close()
  })
  server.listen(8787, "127.0.0.1")

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "kilo-gateway:inference kilo-gateway:profile.read",
    resource: GATEWAY,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  })
  console.log(`Open in browser:\n${ISSUER}/authorize?${params}`)
})

let tokens = await tokenRequest({
  grant_type: "authorization_code",
  client_id: CLIENT_ID,
  code,
  redirect_uri: REDIRECT_URI,
  code_verifier: verifier,
})
console.log("expires_in", tokens.expires_in, "scope", tokens.scope)

const inferenceToken = tokens.access_token
const profileToken = tokens.issued_tokens.find((t: { scope: string }) => t.scope === "kilo-gateway:profile.read")?.access_token

const profile = await (await fetch(`${GATEWAY}/api/v1/profile`, {
  headers: { Authorization: `Bearer ${profileToken}` },
})).json()
console.log("profile", profile)

const completion = await (await fetch(`${GATEWAY}/api/v1/chat/completions`, {
  method: "POST",
  headers: { Authorization: `Bearer ${inferenceToken}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "<model-id>", messages: [{ role: "user", content: "Hello" }] }),
})).json()
console.log("completion", completion)

// Refresh: serialize per user, persist tokens.refresh_token atomically before use.
tokens = await tokenRequest({
  grant_type: "refresh_token",
  client_id: CLIENT_ID,
  refresh_token: tokens.refresh_token,
})
console.log("refreshed scope", tokens.scope)

// Revoke with the current refresh token, never the JWT access token.
await fetch(`${ISSUER}/revoke`, {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ client_id: CLIENT_ID, token: tokens.refresh_token }).toString(),
})
console.log("revoked")
```

## Device code flow for CLIs and headless apps

Apps that cannot open a browser can use the RFC 8628 device grant. It needs no `redirect_uri`, and it creates the same kind of grant family, so refresh, revoke, and consent withdrawal work the same way.

Declare the grant in your metadata document:

```json
{
  "client_id": "https://app.example.com/oauth/client.json",
  "client_name": "Example CLI",
  "grant_types": ["urn:ietf:params:oauth:grant-type:device_code"],
  "token_endpoint_auth_method": "none"
}
```

When the document declares only the device-code URN, `redirect_uris` is not required. To support both flows, declare both grants and include your `redirect_uris`.

### Request a device code

```text
POST https://uts.kiloapps.io/device_authorization
Content-Type: application/x-www-form-urlencoded
```

Send `client_id` and `scope`. The response contains `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in` (600 seconds), and `interval` (5 seconds).

{% callout type="warning" %}
Show `user_code` and `verification_uri` prominently. A code that arrives through `verification_uri_complete` always requires a passkey step-up, even right after a fresh sign-in, and an account without a passkey cannot approve a link. Offer the complete link only as an optional shortcut. Direct the user to type the code at `verification_uri` when a link cannot be approved.
{% /callout %}

The user approves at `https://uts.kiloapps.io/device`. The user signs in to Kilo, sees your app name and requested access, and approves with a sign-in less than 10 minutes old or after a passkey step-up.

### Poll for the token

```text
POST https://uts.kiloapps.io/token
Content-Type: application/x-www-form-urlencoded
```

Send `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code`, and `client_id`. Poll no faster than `interval` seconds.

| Error | Meaning |
|---|---|
| `authorization_pending` | The user has not approved yet. Keep polling at the same interval. |
| `slow_down` | Poll less often. Add 5 seconds to your interval and continue. |
| `access_denied` | The user denied the request. Stop. |
| `expired_token` | The device code expired. Start a new device authorization. |
| `invalid_grant` | The code is unknown, already redeemed, or tokens could not be issued. Start a new device authorization. Never retry a spent code. |

The device code is single use. Redeeming it twice revokes the grant family, exactly like a replayed authorization code. Never retry a poll whose response you lost. Start a new device authorization instead.

## Disconnect, revoke, and introspect

Revoke with the refresh token, never the JWT access token:

```text
POST https://uts.kiloapps.io/revoke
Content-Type: application/x-www-form-urlencoded
```

Send `client_id` and `token` (the refresh token). Revoking a refresh token ends the whole grant family. A successful call answers `200` with an empty body. Passing a JWT access token answers `400 unsupported_token_type`.

`/revoke` leaves the remembered consent row active, so reconnecting the same client, organization, and scopes does not prompt again. Users review and withdraw consent itself at `https://uts.kiloapps.io/signin/apps`. Withdrawing consent ends every live grant family for that consent.

To check a refresh token, send `client_id` and `token` to `POST https://uts.kiloapps.io/introspect`. An active token answers `200` with `"active": true`. An unknown, revoked, or expired token, and any access token, answers `{"active":false}`.

Revocation takes effect in the authorization service immediately. An issued access token can keep working until it expires, at most 10 minutes, if the revocation has not reached the verifying service yet. Do not rely on revocation as an instant kill switch for an in-flight request.

## Current limitations

- **Not an OpenID Connect provider.** There is no `/.well-known/openid-configuration`, no `id_token`, no `/userinfo`, and no `openid`, `email`, or `profile` scope. The access token's `sub` is an opaque Kilo account UUID and `org` is an organization UUID. Neither is an email address or a display name.
- **Public clients only.** There is no dynamic client registration at `/register`, no developer portal, no confidential client, no `client_secret`, and no `client_credentials` grant.
- **Two scopes for third-party clients.** `kilo-gateway:inference` and the optional read-only `kilo-gateway:profile.read` are the scopes a third-party client can hold from this guide. Other gateway and account scopes belong to Kilo's own clients. Requesting one answers `invalid_scope`.
- **No DPoP for third-party clients.** Do not send a `DPoP` header or `dpop_jkt`. The discovery metadata does not advertise `dpop_signing_alg_values_supported` for third-party use.
- **No implicit or hybrid flow.** `response_type` must be `code`, and PKCE `S256` is mandatory.
- **A consent is a grant.** Withdrawing consent at `https://uts.kiloapps.io/signin/apps` ends the grant family. Refresh calls then answer `invalid_grant`, and issued access tokens stop working as the revocation reaches Kilo's services.

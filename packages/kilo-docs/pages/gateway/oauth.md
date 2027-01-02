---
title: "OAuth 2.1 for third-party apps"
description: "Connect a third-party app to the Kilo AI Gateway on behalf of a user with OAuth 2.1, PKCE, Client ID Metadata Documents, and the device code flow."
---

# OAuth 2.1 for third-party apps

This guide is for an external app that acts for a user's Kilo account and calls the Kilo AI Gateway. Instead of asking the user to create and paste an API key, your app sends the user through an OAuth 2.1 authorization flow and receives short-lived access tokens.

For self-service integrations, there is no client secret and no app review step. Hosted and cross-platform apps publish a Client ID Metadata Document (CIMD) at an HTTPS URL and pass that URL as `client_id`; Kilo fetches that file when a user starts the flow. Local apps and MCP harnesses that do not host a metadata document can instead use loopback-only RFC 7591 dynamic client registration at `POST https://uts.kiloapps.io/register`. (Kilo-assigned partner client IDs use their assigned redirect rules without hosting a metadata document and still show the full browser consent review on reconnect; otherwise they follow the same OAuth 2.1, PKCE, device code, scope, refresh, and revocation contract below.)

## Flow at a glance

1. For self-service integrations, either host a Client ID Metadata Document at a stable HTTPS URL and use that URL as your `client_id`, or (for local/loopback apps) register dynamically at `POST https://uts.kiloapps.io/register` to receive a `client_id`. (Kilo-assigned partner clients skip both and use their assigned `client_id`.)
2. Send the user's browser to the authorization endpoint with PKCE (`S256`), your scope, and your resource indicator.
3. The user signs in to Kilo and approves your app, choosing a personal or organization account.
4. Kilo redirects back to your `redirect_uri` with a single-use `code`, plus `state` and `iss`.
5. Exchange the code at the token endpoint for an access token and a rotating refresh token.
6. Call the AI Gateway with `Authorization: Bearer <access_token>`.
7. Refresh before the access token expires. Refresh tokens rotate on every use.
8. Revoke the refresh token when the user disconnects.

Apps that cannot open a browser, such as CLIs and headless apps, use the [device code flow](#device-code-flow-for-clis-and-headless-apps) instead.

Browser single-page apps can call the discovery, token, revocation, device authorization, and JWKS endpoints, and the public AI Gateway routes, directly from the browser. Those routes return `Access-Control-Allow-Origin: *` and answer CORS preflight requests. You do not need a proxy solely to satisfy CORS.

{% callout type="note" %}
All endpoints in this guide are production endpoints. Send every URL exactly as written.
{% /callout %}

## Discovery endpoints

| Document | URL |
|---|---|
| Authorization server metadata (RFC 8414) | `https://uts.kiloapps.io/.well-known/oauth-authorization-server` |
| OpenID Connect Discovery 1.0 metadata | `https://uts.kiloapps.io/.well-known/openid-configuration` |
| AI Gateway protected resource metadata (RFC 9728) | `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource` |
| Signing keys (JWKS) | `https://uts-feed.kiloapps.io/.well-known/jwks.json` |
| User consent management | `https://uts.kiloapps.io/signin/apps` |

The authorization server metadata reports:

| Field | Value |
|---|---|
| `issuer` | `https://uts.kiloapps.io` |
| `authorization_endpoint` | `https://uts.kiloapps.io/authorize` |
| `pushed_authorization_request_endpoint` | `https://uts.kiloapps.io/par` |
| `token_endpoint` | `https://uts.kiloapps.io/token` |
| `revocation_endpoint` | `https://uts.kiloapps.io/revoke` |
| `registration_endpoint` | `https://uts.kiloapps.io/register` |
| `device_authorization_endpoint` | `https://uts.kiloapps.io/device_authorization` |
| `grant_types_supported` | `["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code", "urn:ietf:params:oauth:grant-type:token-exchange", "urn:ietf:params:oauth:grant-type:jwt-bearer"]` |
| `response_types_supported` | `["code"]` |
| `code_challenge_methods_supported` | `["S256"]` |
| `token_endpoint_auth_methods_supported` | `["none", "private_key_jwt"]` (plus `"attest_jwt_client_auth"` when client attestation is configured) |
| `authorization_details_types_supported` | `["kilo_mcp_tool"]` |
| `acr_values_supported` | `["urn:kilocode:acr:aal1", "urn:kilocode:acr:aal2"]` |
| `client_id_metadata_document_supported` | `true` |
| `authorization_response_iss_parameter_supported` | `true` |

The OpenID Connect Discovery 1.0 metadata document at `/.well-known/openid-configuration` also reports `prompt_values_supported`: `["none", "login", "consent", "create"]`.

`private_key_jwt` belongs to Kilo's own web client. Your app is a public client and uses `none`.

{% callout type="warning" %}
The authorization server metadata does not advertise `dpop_signing_alg_values_supported` or `introspection_endpoint`. Third-party clients must not send a `DPoP` header or a `dpop_jkt` parameter: `/authorize` rejects `dpop_jkt` with `400 invalid_request`, `/token` rejects a `DPoP` header with `400 invalid_request`, and `/introspect` serves first-party DPoP clients only (returning `400 unauthorized_client` for third-party clients). `/revoke` does not check DPoP.
{% /callout %}

The AI Gateway metadata names the resource and its authorization server:

```json
{
  "resource": "https://ai-gateway.kilo.ai",
  "authorization_servers": ["https://uts.kiloapps.io"],
  "scopes_supported": ["kilo-gateway:inference", "kilo-gateway:profile.read"],
  "bearer_methods_supported": ["header"],
  "resource_documentation": "https://kilo.ai/docs/gateway/oauth"
}
```

Each supported endpoint other than the Gemini-style model routes and `GET /api/v1/models` noted below also has its own metadata document at the same path with the endpoint path appended. For example, `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource/api/v1/chat/completions` advertises only `kilo-gateway:inference`, and `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource/api/v1/profile` advertises only `kilo-gateway:profile.read`. `GET /api/v1/models` has no endpoint-specific metadata document; `https://ai-gateway.kilo.ai/.well-known/oauth-protected-resource/api/v1/models` returns `404`. When an inference request to an endpoint with endpoint-specific metadata reaches the gateway with no `Authorization` header and a canonical, query-free URL, the `401` response carries a `WWW-Authenticate` challenge whose `Bearer` `resource_metadata` parameter points to that endpoint's metadata URL, so a client can discover the flow from a refused call alone.

## Scopes and resource

| Scope | What it allows |
|---|---|
| `kilo-gateway:inference` | Run AI Gateway inference for the consented account or organization. |
| `kilo-gateway:profile.read` | Read the consented account or organization profile and balance. Optional and read-only. |
| `openid` | OpenID Connect sign-in: mints an `id_token` signed with one of the advertised algorithms (`ML-DSA-87`, `ES384`, or `EdDSA`) containing `sub`, `sid`, `iss`, `aud`, `exp`, `iat`, `auth_time`, `amr`, `acr`, `at_hash`, and `nonce` when sent, and grants access to `GET`/`POST https://uts.kiloapps.io/userinfo`. |
| `email` | Must be requested alongside `openid`: releases `email` and `email_verified` in the `id_token` and `/userinfo` response. |

The `kilo-gateway:inference` scope covers these endpoints:

| Path | Use |
|---|---|
| `/api/v1/chat/completions` | OpenAI-compatible chat completions |
| `/api/v1/responses` | OpenAI-compatible responses |
| `/api/v1/messages` | Anthropic-compatible messages |
| `/api/v1/embeddings` | Embeddings |
| `/api/v1/audio/transcriptions` | Audio transcription |
| `/api/v1/systemone` | System One decisions |
| `/api/v1/models/{model}:generateContent` | Gemini-compatible content generation |
| `/api/v1/models/{model}:streamGenerateContent` | Gemini-compatible streamed content generation |
| `/api/v1beta/models/{model}:generateContent` | Gemini-compatible content generation (`v1beta` compatibility base URL) |
| `/api/v1beta/models/{model}:streamGenerateContent` | Gemini-compatible streamed content generation (`v1beta` compatibility base URL) |
| `/api/v1/{model}:generateContent` | Gemini-compatible content generation (no `models/` prefix) |
| `/api/v1/{model}:streamGenerateContent` | Gemini-compatible streamed content generation (no `models/` prefix) |
| `/api/v1beta/{model}:generateContent` | Gemini-compatible content generation (`v1beta` compatibility base URL, no `models/` prefix) |
| `/api/v1beta/{model}:streamGenerateContent` | Gemini-compatible streamed content generation (`v1beta` compatibility base URL, no `models/` prefix) |
| `GET /api/v1/models` | List models available to the consented account or organization |

Send one of these resource indicators as the `resource` parameter:

- The origin: `https://ai-gateway.kilo.ai`
- An exact endpoint URL, such as `https://ai-gateway.kilo.ai/api/v1/chat/completions` for `kilo-gateway:inference`, or `https://ai-gateway.kilo.ai/api/v1/profile` for `kilo-gateway:profile.read`
- The service URN: `urn:kilo:service:kilo-gateway`

Gemini-style model routes (such as `/api/v1/models/{model}:generateContent`, `/api/v1/{model}:generateContent`, their `streamGenerateContent` equivalents, and their `/api/v1beta/...` equivalents) do not have endpoint-specific metadata documents and are not accepted as exact endpoint resource indicators. `GET /api/v1/models` also has no endpoint-specific metadata document; use the origin `https://ai-gateway.kilo.ai` or the service URN `urn:kilo:service:kilo-gateway` as the `resource` for it, and do the same for those Gemini-style routes.

UTS checks scope validity first: an unknown, malformed, or disallowed scope is refused with `invalid_scope`. UTS checks `resource` next: an unknown resource, or a resource that does not admit a requested scope, such as `/api/v1/profile` with `kilo-gateway:inference`, is refused with `invalid_target`.

### Multiple scopes and issued tokens

UTS mints one JWT per scope. The token response lists every token in `issued_tokens[]`.

When `/authorize` receives `scope=kilo-gateway:inference kilo-gateway:profile.read` and `/token` omits both `scope` and endpoint-specific `resource` filters, UTS sorts the scopes alphabetically by default. The top-level `access_token` is then the `kilo-gateway:inference` token, and `issued_tokens` contains both tokens. When a token request supplies an explicit `scope` list—or supplies only endpoint-specific `resource` values without `scope`—UTS mints only the matching scopes in the supplied order, so `issued_tokens[0]` and the top-level `access_token` are the first selected scope. (Mixing an endpoint-specific `resource` with another audience-wide `resource` while omitting `scope` returns `invalid_target`; pass `scope` explicitly when combining them.)

Match the entry by its `scope` value for every endpoint. Do not assume the top-level token carries the scope a given endpoint needs.

## Publish a client ID metadata document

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
| `grant_types` | No | `authorization_code`, `refresh_token`, or `urn:ietf:params:oauth:grant-type:device_code`. When present, it must include an interactive grant (`authorization_code` or the device-code URN); declaring only `["refresh_token"]` is refused. When omitted, `authorization_code` is assumed and refresh stays eligible. |
| `response_types` | No | If present, exactly `["code"]`. |
| `token_endpoint_auth_method` | No | If present, exactly `"none"`. |
| `token_endpoint_auth_methods_supported` | No | If present, exactly `["none"]`. |
| `post_logout_redirect_uris` | No | Up to 32 exact canonical URIs, each at most 2048 characters, using the same accepted schemes and canonical-form rules as `redirect_uris` (see [Redirect URI rules](#redirect-uri-rules)). Accepted as `post_logout_redirect_uri` at `/logout`. When omitted, `/logout` matches `post_logout_redirect_uri` against `redirect_uris`. Invalid or over-limit values do not refuse the document; they register no post-logout redirect URIs. |
| `id_token_signed_response_alg` | No | If present, one of `"ML-DSA-87"`, `"ES384"`, or `"EdDSA"`. |
| `jwks` | No | Inline JSON Web Key Set (`{ "keys": [...] }`) containing the client's public keys. |
| `backchannel_logout_uri` | No | An `https://` URL that receives signed `logout+jwt` notifications for Back-Channel Logout 1.0. The URL may use a port, root path, or query, but must contain no user info or fragment, and both its raw string and its canonical form must be at most 2048 characters. Its host must satisfy the same public-host rules as the metadata document URL (see [Hosting rules](#hosting-rules)). An invalid value does not refuse the document; UTS simply sends no logout tokens. |
| `backchannel_logout_session_required` | No | Boolean accepted for Back-Channel Logout 1.0 compatibility. Whether this member is `true`, `false`, or omitted, logout tokens always carry both `sub` and `sid` (matching the ID Token's `sid`). |

A document that carries `client_secret` or `client_secret_expires_at` is refused. This server does not issue shared secrets.

Refresh stays eligible when the document omits `grant_types`, lists `refresh_token`, or lists the device-code URN. When the document lists only `["authorization_code"]`, UTS issues access tokens only, with no `refresh_token` or `refresh_token_expires_in`. Updating an existing document to remove refresh eligibility stops refreshes for existing grants once the updated document is reloaded: for an authorization-code-only client, removing `refresh_token` from `grant_types` ends refresh for grants already issued.

### Redirect URI rules

HTTPS and native custom-scheme entries are matched as exact strings. HTTP loopback entries allow any ephemeral port (RFC 8252 section 7.3) while requiring exact scheme, host, path, and query. Every value must be in canonical form: no fragment, no user info, and exactly the serialized URL.

| Kind | Accepted form |
|---|---|
| HTTPS | Any exact `https://` URL, for example `https://app.example.com/oauth/callback`. |
| Loopback | Self-service CIMD: `http://127.0.0.1`, `http://[::1]`, or `http://localhost` (any ephemeral port, exact path and query). Kilo-assigned partner client IDs follow their assigned rule (typically `http://127.0.0.1:<port>/callback` or `http://[::1]:<port>/callback`; `localhost` is refused). |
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
| Host | A public DNS name with at least two labels. No IP address, no `localhost`, no `.local`, `.internal`, `.localhost`, or `.home.arpa` name, and no Kilo-owned domain (`kiloapps.io`, `kilo.ai`, `kilocode.ai`, `kilosessions.ai`, or `kilo-sts.dev`). |
| Canonical form | The URL must serialize to exactly the string you use as `client_id`. |
| Length | At most 2048 characters. |

The response must also satisfy these rules:

| Rule | Detail |
|---|---|
| Status | `200`. Kilo does not follow redirects. |
| Content type | `application/json` or any `application/*+json` type. |
| Size | At most 8 KiB of body. |
| Time | The whole request must finish within 5 seconds. |
| Encoding | Valid UTF-8. A leading byte order mark is stripped. |
| Revalidation | A `304 Not Modified` is accepted only on a conditional `If-None-Match` revalidation. An unsolicited `304` is refused. |

### Caching and failure behavior

Kilo caches the document according to your `Cache-Control` header. `s-maxage` takes precedence over `max-age` when both are present; the selected value is clamped to 300 seconds (5 minutes) minimum and 86400 seconds (24 hours) maximum. A response that sends `no-store`, or an unqualified `private` directive (no field-name list), is refused. An unqualified `no-cache` directive (no field-name list) or `max-age=0` is clamped to the 300-second floor. When you send no header, Kilo caches for 3600 seconds (1 hour) by default. Send `Cache-Control: max-age=300` while you change redirect URIs, and a longer value in steady state. A strong `ETag` lets Kilo revalidate with a conditional request.

Adding or changing a redirect URI does not break existing grants, and a new redirect URI takes effect only after the cached copy expires or revalidates. However, as noted under `grant_types` above, updating your document so that it no longer permits `refresh_token` stops refreshes for existing grants once the updated document is reloaded.

Kilo fetches the document on the user's authorization request, so a broken document shows up as a failed sign-in attempt:

| Situation | Result |
|---|---|
| Document missing, not JSON, too large, invalid, or naming another `client_id` | `400 invalid_client` with an actionable `error_description`. On a verified `200` JSON `client_id` mismatch during revalidation (CIMD §6.1), UTS also revokes the client's active consents and grant families. |
| Document host answers `5xx`, `429`, `408`, times out, or the connection fails | `503 temporarily_unavailable` with `Retry-After` and no `error_description`. |
| Document host redirects | `400 invalid_client`. Redirects are never followed. |
| Too many new clients from one network, or the metadata fetch budget is spent | `429 temporarily_unavailable` with `Retry-After`. |

On a browser navigation to `/authorize`, Kilo renders an HTML error or retry page instead of JSON. For a non-blocked metadata validation failure, that page carries safe detail text naming the problem. Machine calls, such as `/device_authorization` and non-HTML `/authorize` requests, receive the JSON errors above.

Failed fetches are cached negatively for 60 seconds, doubling up to 1 hour after consecutive failures. The remembered refusal is served for the whole window, including on `/authorize` and `/device_authorization` responses. Plan for a retry right after you fix a document to see the remembered refusal briefly.

## Authorization code flow with PKCE

Send the user's browser to (`POST` with `application/x-www-form-urlencoded` body parameters is also accepted):

```text
GET https://uts.kiloapps.io/authorize
```

| Parameter | Required | Value |
|---|---|---|
| `response_type` | Yes | `code` |
| `client_id` | Yes | Your Client ID Metadata Document URL (self-service), or your Kilo-assigned partner `client_id`. |
| `redirect_uri` | Conditional | Required when your document registers multiple URIs, uses an ephemeral loopback port, or uses a Kilo-assigned partner `client_id`. Optional for a self-service CIMD client with exactly one registered redirect URI. |
| `scope` | Yes | Any allowed combination of `kilo-gateway:inference`, `kilo-gateway:profile.read`, `openid`, and `email` (where `email` requires `openid`). |
| `resource` | Recommended | `https://ai-gateway.kilo.ai` for gateway scopes (also valid on mixed requests such as `scope=openid kilo-gateway:inference` because OIDC scopes target the issuer and are excluded from `resource` matching; omit `resource` for OIDC-only requests). |
| `code_challenge` | Yes | `BASE64URL(SHA256(ASCII(code_verifier)))`, 43 characters. |
| `code_challenge_method` | Yes | `S256` |
| `state` | Recommended | A fresh unpredictable value per attempt, at most 1024 characters. |
| `org` | No | A Kilo organization UUID to preselect on the consent screen. |
| `nonce` | No | OIDC Core 1.0 value (up to 512 non-control characters) echoed verbatim in the issued `id_token`. Valid only when `openid` is requested. |
| `prompt` | No | OIDC Core 1.0 `none`, or any of `login` and `consent` once, or standalone `create` to start user registration (valid when `openid` is requested; `prompt=consent` also forces consent review). |
| `max_age` | No | OIDC Core 1.0 non-negative integer seconds since last authentication (valid when `openid` is requested). |
| `request_uri` | No | Single-use `urn:ietf:params:oauth:request_uri:...` returned by `POST /par` (RFC 9126). Send alongside `client_id`; pushed parameters replace other query parameters. |
| `authorization_details` | No | Optional JSON array of structured request objects (RFC 9396), up to 4 items and 1024 characters. Supports `type: "kilo_mcp_tool"` (`server`, `actions`, `locations`, `repo`, `max_usd`). Requests with `authorization_details` always show explicit consent review and never silently reuse stored consent. Malformed or unsupported values answer `invalid_authorization_details`. |
| `acr_values` | No | Optional space-delimited authentication assurance levels (RFC 9470): `urn:kilocode:acr:aal1` (standard sign-in) or `urn:kilocode:acr:aal2` (passkey sign-in). Unsatisfiable requests answer `unmet_authentication_requirements`. |

Generate a fresh `code_verifier` of 43 to 128 characters from `[A-Za-z0-9._~-]` for each attempt. Store the verifier and `state` as one pair per attempt. Do not send `dpop_jkt`, a `DPoP` header, `client_secret`, or any other client authentication.

### Pushed Authorization Requests (PAR — RFC 9126)

Instead of putting authorization parameters in the browser URL, your app can push them directly to `POST https://uts.kiloapps.io/par` (`Content-Type: application/x-www-form-urlencoded`, up to 3072 characters of serialized parameters):

```bash
curl -sS -X POST https://uts.kiloapps.io/par \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "response_type=code" \
  -d "client_id=https://app.example.com/oauth/client.json" \
  -d "redirect_uri=https://app.example.com/oauth/callback" \
  -d "scope=kilo-gateway:inference" \
  -d "resource=https://ai-gateway.kilo.ai" \
  -d "code_challenge=$CHALLENGE" \
  -d "code_challenge_method=S256" \
  -d "state=$STATE"
```

A valid push answers `201 Created` with `Cache-Control: no-store`:

```json
{
  "request_uri": "urn:ietf:params:oauth:request_uri:...",
  "expires_in": 90
}
```

Then redirect the user's browser to `https://uts.kiloapps.io/authorize?client_id=<client_id>&request_uri=<request_uri>`. Each `request_uri` is bound to `client_id`, expires after 90 seconds, and is single use. Resolution at `/authorize` is rate-limited per network (`429 temporarily_unavailable` with `Retry-After`).

### What the user sees

After signing in to Kilo, the user sees a consent page showing your `client_name`, the metadata URL under **Registered at** (self-service CIMD clients) or the assigned identifier under **Client ID** (Kilo-assigned partner clients), the exact `redirect_uri`, the organization, and one checkbox per scope. Consent is remembered per account, app, organization, scope set, and canonical RFC 8707 `resource` set (CIMD §10.12). For self-service CIMD clients, a later request with the same client, organization, scopes, and resources completes without showing the page again; Kilo-assigned partner client IDs still show the full browser consent review on reconnect.

The organization picker preselects the organization of the user's most recent active consent for your app. The `org` parameter only decides the preselection when the account holds no active organization consent for your app, and the user can always change the selection. Treat `org` as a hint, not as a binding request. When your app needs a specific organization, read the issued token's `org` claim.

Approving is a sensitive action. A plain `Allow` completes the request without another passkey check when the browser sign-in is less than 10 minutes old, when this browser session already passed a passkey step-up in the last 10 minutes, or when the approved organization already holds an active consent for your app with the exact requested scope and `resource` set. Otherwise the page labels its button `Allow with passkey` and runs the passkey check. When the browser sign-in is more than 10 minutes old and no recent step-up exists, the user must pass that check or sign in again.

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
| `client_id` | Yes | Your Client ID Metadata Document URL (self-service), or your Kilo-assigned partner `client_id`. |
| `code` | Yes | The `code` from the callback. |
| `redirect_uri` | Conditional | Required when sent to `/authorize` (and for multi-URI or partner clients), matching the exact URI sent to `/authorize`. Optional for a self-service CIMD client with exactly one registered redirect URI. |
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

The top-level members describe the first token in `issued_tokens`. With both scopes requested and no explicit `scope` on `/token`, `issued_tokens` holds the inference token and the profile token, sorted alphabetically by scope.

`refresh_token` and `refresh_token_expires_in` are present when refresh stays eligible for your document: `grant_types` is omitted, or lists `refresh_token`, or lists the device-code URN. A document that lists only `["authorization_code"]` receives access tokens only, with no refresh fields.

{% callout type="danger" %}
The authorization code is strictly single use. Redeeming it twice, even with the same verifier after a lost response, revokes the whole grant family. Do not retry a code exchange. When you never received the response, send the user through authorization again.
{% /callout %}

## Refresh tokens

```text
POST https://uts.kiloapps.io/token
Content-Type: application/x-www-form-urlencoded
```

Send `grant_type=refresh_token`, your `client_id`, and the current `refresh_token`. You can send a `scope` that is a subset of the granted scopes (or endpoint-specific `resource` values when `scope` is omitted). That selection chooses which access tokens this response mints only. It does not permanently narrow the grant family's stored scopes, so a later refresh that omits both `scope` and endpoint-specific `resource` filters mints the full granted set again. `issued_tokens[]` contains only the selected scopes, in the order sent, so the top-level `access_token` is the first selected scope. You can never widen the grant with `scope`.

| Credential | Lifetime |
|---|---|
| Authorization code | 60 seconds, single use |
| Access token | 10 minutes (600 seconds) |
| Refresh token idle lifetime | 30 days, renewed by each rotation |
| Grant family hard maximum | 90 days from the first authorization |

Refresh early enough on a timer, or refresh once on the first `401`. Never do both at once without the lock described below.

On a refresh response, `refresh_token_expires_in` is the smaller of the 30-day idle lifetime and the time remaining until the grant family's 90-day hard maximum. Near the maximum, a rotated refresh token can therefore carry far less than 30 days.

Rotating within 30 seconds of the previous rotation answers `429 temporarily_unavailable` with `Retry-After`. UTS leaves the current refresh token valid and unrotated in that case, so waiting for `Retry-After` and retrying with the same current refresh token is safe. That retry rule applies only to this `429` cooldown. Do not retry after a `503` or a lost response.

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
  "balance": { "credits": 14.25, "isDepleted": false }
}
```

`organization` is `null` for a personal approval. `account.name` and `account.email` are nullable (`string | null`). `balance.credits` reflects the current read-only ledger balance (without triggering credit-expiration writes, so credits due to expire settle on the next inference or billing operation), and `balance.isDepleted` is `true` when `credits` is less than or equal to 0. The response carries `Cache-Control: private, no-store`.

### Gateway error handling

Branch on the HTTP status, then inspect the top-level string `error`, `error_type`, `error.code` (when `error` is an object), and the `WWW-Authenticate` header (which carries `error="insufficient_scope"` on scope mismatches). The gateway has no single error envelope.

| Status | Meaning | Client action |
|---|---|---|
| `401` | The token is missing, malformed, expired, or revoked. | Refresh once under your per-user lock, then retry the gateway call. A `401` with no `Authorization` header on a paid model only occurs when no credential was sent. |
| `403` | Organization mismatch, SSO required, a blocked account, or `insufficient_scope`. Calling `/api/v1/profile` with an inference token returns `insufficient_scope`. | For `insufficient_scope`, pick the matching scope token from `issued_tokens[]`, or re-authorize with the required scope. For the other `403` cases, stop. Do not retry with a different organization header unless it exactly matches the token binding. |
| `429` | Rate limit. | Honor `x-should-retry`: back off and retry when it allows retry, and do not retry when `x-should-retry: false`. Honor `Retry-After` when present. |
| `503` | Account check or upstream service temporarily unavailable. | Honor `Retry-After` when present, otherwise back off. This applies to gateway calls, not to `/token` grant retries. |

## Minimal working reference script

This zero-dependency Node example uses only built-in `crypto`, `http`, and `fetch`. Register `http://127.0.0.1:8787/callback` in your Client ID Metadata Document before you run it. Set `CLIENT_ID` to your document URL and set `MODEL`, through `KILO_MODEL` or by editing the constant. The default model is `kilo-auto/free`.

```typescript
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"

const CLIENT_ID = "https://app.example.com/oauth/client.json"
const REDIRECT_URI = "http://127.0.0.1:8787/callback"
const ISSUER = "https://uts.kiloapps.io"
const GATEWAY = "https://ai-gateway.kilo.ai"
const MODEL = process.env.KILO_MODEL ?? "kilo-auto/free"

const verifier = randomBytes(48).toString("base64url")
const challenge = createHash("sha256").update(verifier).digest("base64url")
const state = randomBytes(24).toString("base64url")

async function tokenRequest(fields: Record<string, string>) {
  const response = await fetch(`${ISSUER}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  })
  const text = await response.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {
    // Non-JSON error bodies reach the throw below with their raw text.
  }
  if (!response.ok) throw new Error(`token ${response.status}: ${text}`)
  return body
}

let timeout: ReturnType<typeof setTimeout>
const { code } = await new Promise<{ code: string }>((resolve, reject) => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1:8787")
    if (url.pathname !== "/callback") return res.writeHead(404).end()
    if (url.searchParams.get("state") !== state) {
      return res
        .writeHead(400, { "Content-Type": "text/plain" })
        .end("Unexpected callback. Sign-in is still waiting in the app.")
    }
    clearTimeout(timeout)
    server.close()
    const error = url.searchParams.get("error")
    const codeValue = url.searchParams.get("code")
    if (url.searchParams.get("iss") !== ISSUER || error !== null || codeValue === null) {
      res
        .writeHead(400, { "Content-Type": "text/plain" })
        .end("Sign-in failed. Return to the app and try again.")
      reject(new Error(`authorization failed: ${error ?? "invalid callback"}`))
      return
    }
    res.writeHead(200, { "Content-Type": "text/plain" }).end("You can close this tab.")
    resolve({ code: codeValue })
  })
  timeout = setTimeout(() => {
    server.close()
    reject(new Error("authorization timed out"))
  }, 5 * 60 * 1000)
  server.once("error", (error) => {
    clearTimeout(timeout)
    reject(error)
  })
  server.once("listening", () => {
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
  server.listen(8787, "127.0.0.1")
})

let tokens = await tokenRequest({
  grant_type: "authorization_code",
  client_id: CLIENT_ID,
  code,
  redirect_uri: REDIRECT_URI,
  code_verifier: verifier,
})
console.log("expires_in", tokens.expires_in, "scope", tokens.scope)

let latestRefreshToken: string | undefined = tokens.refresh_token
let revoked = false
try {
  const inferenceToken = tokens.issued_tokens.find(
    (t: { scope: string }) => t.scope === "kilo-gateway:inference",
  )?.access_token
  const profileToken = tokens.issued_tokens.find(
    (t: { scope: string }) => t.scope === "kilo-gateway:profile.read",
  )?.access_token

  if (!inferenceToken || !profileToken) throw new Error("token response missing requested gateway scopes")
  const profileResponse = await fetch(`${GATEWAY}/api/v1/profile`, {
    headers: { Authorization: `Bearer ${profileToken}` },
  })
  if (!profileResponse.ok) throw new Error(`profile ${profileResponse.status}: ${await profileResponse.text()}`)
  console.log("profile", await profileResponse.json())

  const completionResponse = await fetch(`${GATEWAY}/api/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${inferenceToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "Hello" }] }),
  })
  if (!completionResponse.ok) throw new Error(`completion ${completionResponse.status}: ${await completionResponse.text()}`)
  console.log("completion", await completionResponse.json())

  // Refresh: serialize per user, persist tokens.refresh_token atomically before use.
  tokens = await tokenRequest({
    grant_type: "refresh_token",
    client_id: CLIENT_ID,
    refresh_token: tokens.refresh_token,
  })
  latestRefreshToken = tokens.refresh_token
  console.log("refreshed scope", tokens.scope)

  // Revoke with the current refresh token, never the JWT access token.
  const revokeResponse = await fetch(`${ISSUER}/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, token: tokens.refresh_token }).toString(),
  })
  if (!revokeResponse.ok) throw new Error(`revoke ${revokeResponse.status}: ${await revokeResponse.text()}`)
  revoked = true
  console.log("revoked")
} finally {
  // Best-effort cleanup if a gateway or refresh step throws so the demo grant is not left active.
  if (!revoked && latestRefreshToken) {
    await fetch(`${ISSUER}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT_ID, token: latestRefreshToken }).toString(),
    }).catch(() => undefined)
  }
}
```

## Device code flow for CLIs and headless apps

Apps that cannot open a browser can use the RFC 8628 device grant. It needs no `redirect_uri`, and it creates the same kind of grant family, so refresh, revoke, and consent withdrawal work the same way.

For self-service CIMD clients, declare the grant in your metadata document (Kilo-assigned partner client IDs already have the device grant enabled in UTS):

```json
{
  "client_id": "https://app.example.com/oauth/client.json",
  "client_name": "Example CLI",
  "grant_types": ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"],
  "token_endpoint_auth_method": "none"
}
```

When the document declares only the device-code URN, `redirect_uris` is not required. Declare `refresh_token` explicitly in the form above. UTS also treats a declared device-code URN as refresh-eligible, so omitting `refresh_token` while declaring the device grant still returns a refresh token. Omitting refresh eligibility entirely is different: a document that lists only `["authorization_code"]` receives access tokens only, with no `refresh_token` or `refresh_token_expires_in`. To support both flows, declare both interactive grants and include your `redirect_uris`.

### Request a device code

```text
POST https://uts.kiloapps.io/device_authorization
Content-Type: application/x-www-form-urlencoded
```

Send `client_id`, `scope`, and optionally `resource` (validated against the requested `scope` per RFC 8707). The response contains `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, and `interval` (5 seconds). `expires_in` is an upper bound of up to 600 seconds. Use the returned value.

`POST /device_authorization` can answer `429 slow_down` with `Retry-After` when one address has too many pending device codes. Wait for `Retry-After` and request a new device authorization. That `429` is different from the `400 slow_down` polling error below, which asks you to add 5 seconds to your poll interval.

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

A successful poll returns the same JSON shape as the authorization code exchange: `access_token`, `token_type`, `expires_in`, `scope`, and `issued_tokens[]`, plus `refresh_token` and `refresh_token_expires_in` when refresh stays eligible. When you request both scopes, `issued_tokens[]` contains one token per scope.

| Error | Meaning |
|---|---|
| `authorization_pending` | The user has not approved yet. Keep polling at the same interval. |
| `slow_down` | Poll less often. Add 5 seconds to your interval and continue. |
| `access_denied` | The user denied the request. Stop. |
| `expired_token` | The device code expired. Start a new device authorization. |
| `invalid_grant` | The code is unknown, already redeemed, or tokens could not be issued. Start a new device authorization. Never retry a spent code. |

The device code is single use. Redeeming it twice revokes the grant family, exactly like a replayed authorization code. Never retry a poll whose response you lost. Start a new device authorization instead.

## Disconnect and revoke

Revoke with the refresh token, never the JWT access token:

```text
POST https://uts.kiloapps.io/revoke
Content-Type: application/x-www-form-urlencoded
```

Send `client_id` and `token` (the refresh token). Revoking a refresh token ends the whole grant family. A successful call answers `200` with an empty body. Passing a JWT access token answers `400 unsupported_token_type`.

`/revoke` leaves the remembered consent row active, so for self-service CIMD clients, reconnecting the same client, organization, scopes, and canonical `resource` set does not prompt again (Kilo-assigned partner client IDs still show the full browser consent review on reconnect). Users review and withdraw consent itself at `https://uts.kiloapps.io/signin/apps`. Withdrawing consent ends every live grant family for that consent.

`POST https://uts.kiloapps.io/introspect` requires first-party DPoP client authentication per RFC 7662 section 2.1 and returns `400 unauthorized_client` for third-party public clients.

Revocation takes effect in the authorization service immediately. An issued access token can keep working until it expires, at most 10 minutes, if the revocation has not reached the verifying service yet. Do not rely on revocation as an instant kill switch for an in-flight request.

### RP-Initiated Logout (OIDC)

Apps that sign users in with OpenID Connect can send the user's browser to `GET` or `POST https://uts.kiloapps.io/logout` (`end_session_endpoint`) with optional `id_token_hint`, `client_id`, `post_logout_redirect_uri`, and `state`. `post_logout_redirect_uri` must match a `post_logout_redirect_uris` entry when your Client ID Metadata Document registers them, or one of your `redirect_uris` otherwise. When an issuer browser session is active, Kilo asks the user to confirm before ending the session; when no session is active, self-service CIMD clients receive a signed-out page rather than an automatic redirect.

### Back-Channel Logout (OIDC)

Register a `backchannel_logout_uri` in your Client ID Metadata Document to receive logout notifications at your backend. When a user's Kilo session ends, UTS sends a signed `logout+jwt` token to that URI per OpenID Connect Back-Channel Logout 1.0. ID Tokens include a `sid` claim identifying the session. Regardless of the `backchannel_logout_session_required` value, logout tokens carry `iss`, `aud`, `iat`, `jti`, the back-channel logout `events` claim, `sub`, and the `sid` matching the ID Token.

Verify the logout token signature against `https://uts-feed.kiloapps.io/.well-known/jwks.json`, validate `iss`, `aud`, and `iat`, and verify that `jti` is present and has not been seen before to reject replays. Confirm that at least one of `sub` or `sid` is present and matches your stored session, validating whichever claims are present (`sid` also matches the ID Token). Reject tokens that omit the `events` claim or contain a `nonce`. Discovery advertises `backchannel_logout_supported: true` and `backchannel_logout_session_supported: true`.

## Organization Service Accounts

Organizations can create dedicated **Service Accounts** (`bot-sa-<uuid>`) for background inference, shared agency or team integrations, and CI/CD pipelines without tying credentials to a human user or consuming a billed seat.

Create and manage Service Accounts in the Kilo web app at `https://app.kilo.ai/organizations/<org-id>/service-accounts` (organization owners and admins only). Each Service Account supports:

- **Scoped access:** Credentials default to `kilo-gateway:inference`. The Identity Assertion JWT Authorization Grant (ID-JAG) and IdP-federated `client_credentials` flows can also request the MCP scopes `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke` for resource `https://mcp.kiloapps.io/mcp` when the Service Account's OIDC trust policy opts in with `extra_claims.scope` and the verified external token's `scope` claim grants the requested scope. Third-party OAuth 2.1, RFC 8693 workload OIDC token exchange, and `kilo_bot_...` API keys remain limited to `kilo-gateway:inference`. Service Accounts cannot sign in interactively, access user profiles, or manage organization settings.
- **Per-account spend caps:** Optional daily and monthly USD limits (UTC calendar windows) enforced even on seat-based Teams and Enterprise organizations.
- **Instant suspension:** Suspending a Service Account cuts off AI Gateway inference immediately for all of its API keys, Workload OIDC tokens, and OAuth access tokens.

Service Accounts support five credential flows:

### 1. Third-party OAuth 2.1 for a Service Account

If your app runs org-wide background inference (for example, an agency-level **Connect to Kilo** button alongside per-user OAuth), use the standard authorization code flow with `scope=kilo-gateway:inference` only:

1. Send the organization owner or admin to `https://uts.kiloapps.io/authorize` with `scope=kilo-gateway:inference` and `resource=https://ai-gateway.kilo.ai` (do not include `kilo-gateway:profile.read` when connecting a Service Account).
2. On the consent screen, the admin selects their organization and picks an active **Organization Service Account**.
3. Exchange the authorization code at `POST https://uts.kiloapps.io/token` as usual.

The issued access tokens and rotating refresh tokens carry `sub: "bot-sa-<uuid>"` and `org: "<org-id>"`. Usage is attributed to the Service Account, capped by its daily/monthly limits, and billed to the organization.

{% callout type="note" %}
Service Account consents are separate from personal consents for the same app and organization. Only organization owners and admins can approve or maintain a Service Account OAuth grant; if the approving admin loses admin/owner status, refresh stops with `400 invalid_grant` until a current org admin reconnects.
{% /callout %}

### 2. Workload OIDC token exchange (RFC 8693)

CI/CD pipelines and cloud workloads can exchange an external OIDC JWT (GitHub Actions, GitLab CI, Google Cloud / GKE, AWS EKS / Kubernetes, CircleCI, Bitbucket Pipelines, Azure / Entra ID, Vercel, Terraform Cloud, or any public HTTPS OIDC issuer) for a short-lived Kilo inference token without storing static secrets:

1. In the organization's **Service Accounts** page, expand the Service Account, open **OIDC Trust Policies**, and add a policy naming the external `issuer`, expected `audience` (defaults to the Kilo UTS issuer listed under [Discovery endpoints](#discovery-endpoints)), `subject_pattern` (exact or bounded `*` wildcard), and `max_ttl_seconds` (`60`–`3600`, default `600`). Choose an **Identity Provider Preset** to pre-fill the issuer, audience hints, and starter `extra_claims`: GitHub Actions, GitLab CI, Google Cloud / GKE, AWS EKS / Kubernetes, CircleCI, Bitbucket Pipelines, Azure / Entra ID, Vercel, Terraform Cloud, or Custom HTTPS OIDC Issuer. See [OIDC trust policies](/docs/collaborate/teams/service-accounts#oidc-trust-policies) for the preset table.
   - **GitHub Actions** (`https://token.actions.githubusercontent.com`): `subject_pattern` must match `repo:<owner>/<repo>:` or `repo:<owner>@<owner-id>/<repo>@<repo-id>:`, and `extra_claims` must include digits-only `repository_id` and `repository_owner_id` matching any embedded `@<owner-id>` or `@<repo-id>`.
   - **GitLab CI** (`https://gitlab.com`): `subject_pattern` must match `project_path:<group>/<project>:ref_type:` (nested groups are supported), and `extra_claims` must include digits-only `project_id` and `namespace_id`.
   - **Google Cloud / GKE** (`https://accounts.google.com`): `subject_pattern` must be an exact 10–30 digit numeric subject ID with no wildcards; the backend does not require `extra_claims` (the UI preset pre-fills an optional `email` row).
   - **Terraform Cloud** (`https://app.terraform.io`): `subject_pattern` must match `organization:<org>:`, and `extra_claims` must include a non-empty `terraform_organization_id` (not required to be numeric).
   - To authorize MCP scopes for ID-JAG or IdP-federated `client_credentials` exchanges, add the desired Kilo workload or MCP scope(s) to the policy's `extra_claims.scope`. Once `extra_claims.scope` names any Kilo workload or MCP scope, it acts as an allowlist across all of them, so include `kilo-gateway:inference` as well if the same policy should still authorize inference. Policies without `extra_claims.scope`, or with only non-Kilo customer-defined values, authorize only `kilo-gateway:inference`.
2. At runtime, exchange the workload's OIDC JWT at `POST https://uts.kiloapps.io/token`:

```bash
curl -sS -X POST https://uts.kiloapps.io/token \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "grant_type=urn:ietf:params:oauth:grant-type:token-exchange" \
  -d "subject_token=$OIDC_JWT" \
  -d "subject_token_type=urn:ietf:params:oauth:token-type:id_token" \
  -d "service_account_id=bot-sa-<uuid>" \
  -d "scope=kilo-gateway:inference" \
  -d "expires_in=600"
```

The response returns a token scoped to `kilo-gateway:inference` and valid for `60`–`600` seconds, capped by the policy's `max_ttl_seconds`. Send the returned token in the `Authorization` header to `https://ai-gateway.kilo.ai/api/v1/...`. This flow does not accept MCP scopes; use ID-JAG or IdP-federated `client_credentials` for `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke`.

### 3. Identity Assertion JWT Authorization Grant (ID-JAG / XAA)

Enterprise IdPs that support `draft-ietf-oauth-identity-assertion-authz-grant` can issue a DPoP-bound ID-JAG (`typ: "oauth-id-jag+jwt"`, carrying `cnf.jkt`, `aud: "https://uts.kiloapps.io"`, `client_id: "bot-sa-<uuid>"`, `resource: "https://ai-gateway.kilo.ai"`, `iat`, `exp`, `jti`) and exchange it at `POST https://uts.kiloapps.io/token` with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`, `assertion=$ID_JAG`, `client_id=bot-sa-<uuid>`, and a matching `DPoP` proof header (unlike interactive third-party `authorization_code`/`refresh_token`/`device_code` grants, the `jwt-bearer` grant requires a `DPoP` proof to verify the ID-JAG's `cnf.jkt` sender constraint). Trust is evaluated against the Service Account's active **OIDC Trust Policies**; by default the response returns a short-lived `kilo-gateway:inference` access token with no refresh token. When both the policy's `extra_claims.scope` and the assertion's `scope` claim authorize an MCP scope, the exchange can request `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke` for resource `https://mcp.kiloapps.io/mcp`. For resource `https://mcp.kiloapps.io/mcp`, omitting `scope` defaults to `kilo-mcp:catalog.read`; `kilo-mcp:catalog.invoke` must be requested explicitly. The verified external token's `scope` claim must explicitly include the requested scope.

### 4. IdP-federated `client_credentials`

IdP-federated `client_credentials` exchanges use the same OIDC trust policies and accept the same MCP scope opt-in as ID-JAG: `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke` for resource `https://mcp.kiloapps.io/mcp` when both the policy's `extra_claims.scope` and the verified external token's `scope` claim grant the requested scope.

### 5. Service-Account API keys (`kilo_bot_...`)

For environments that cannot use OAuth or external OIDC, org owners and admins can mint long-lived `kilo_bot_...` keys directly inside a Service Account card on `https://app.kilo.ai/organizations/<org-id>/service-accounts`:

- Multiple keys can be active per Service Account for zero-downtime rotation (1–365 day expiry, individually revocable).
- Keys minted here are bound to their Service Account; organization bot keys created before Service Accounts existed are legacy unbound keys. If the creator of an unbound organization bot key leaves the organization or is demoted from Owner or Admin, the key is flagged and stops after a 7-day grace window unless an organization Owner or Admin keeps it. Bot keys bound to a Service Account survive their creator's departure or demotion.
- Send `Authorization: Bearer kilo_bot_...` to `https://ai-gateway.kilo.ai/api/v1/...`.
- Bot keys are limited to `kilo-gateway:inference` and cannot request MCP scopes.

## OpenID Connect (OIDC Core 1.0)

UTS is an OpenID Connect Core 1.0 provider for third-party public clients using the authorization code flow with PKCE (`S256`).

- **Discovery:** `GET https://uts.kiloapps.io/.well-known/openid-configuration` publishes the OpenID Provider metadata (`userinfo_endpoint`, `end_session_endpoint`, `backchannel_logout_supported: true`, `backchannel_logout_session_supported: true`, `subject_types_supported: ["public"]`, `id_token_signing_alg_values_supported: ["ML-DSA-87", "ES384", "EdDSA"]`, `claims_supported`, and `request_parameter_supported` / `request_uri_parameter_supported` / `claims_parameter_supported: false`, where `request_uri_parameter_supported: false` refers to remote HTTPS JAR request-object URIs rather than RFC 9126 PAR `urn:ietf:params:oauth:request_uri:...` values).
- **Scopes:** Include `openid` (and optionally `email`) in `scope`. `email` without `openid` is rejected with `invalid_scope`. `profile` claims are not served by UTS.
- **ID Token:** On `authorization_code` exchange (and `refresh_token` refresh when the OIDC scope is included), `/token` returns an `id_token` (`typ: JWT`) signed with one of the advertised algorithms (`ML-DSA-87`, `ES384`, or `EdDSA`) and verifiable against `https://uts-feed.kiloapps.io/.well-known/jwks.json`. Claims include `iss`, `sub` (public Kilo account UUID), `sid` (session identifier used for back-channel logout), `aud` (your `client_id`), `exp` (10 minutes), `iat`, `auth_time`, `amr`, `acr` (`urn:kilocode:acr:aal1` for standard sign-in or `urn:kilocode:acr:aal2` for passkey sign-in), `at_hash` (left half of the access token hash using the hash function for the `id_token` signing algorithm per OIDC Core), `nonce` (echoed from `/authorize` on code exchange), and `email` / `email_verified` when `email` was granted.
- **UserInfo:** Call `GET` or `POST https://uts.kiloapps.io/userinfo` with `Authorization: Bearer <oidc_access_token>` (CORS-enabled with `Cache-Control: no-store`). The endpoint verifies live account, grant family, and signing-key revocation status on every request and returns `{ "sub": "..." }` (plus `"email"` and `"email_verified"` when `email` was granted). Passing an `id_token` or a gateway access token returns `401`.
- **Prompt & freshness:** `prompt=none` returns `login_required`, `consent_required`, or `interaction_required` without showing UI (redirecting back only to HTTPS redirects on the `client_id`'s origin for discovered CIMD clients per RFC 9700 §4.11.2). `prompt=login` and `max_age` force a fresh browser authentication; `prompt=consent` forces consent review. Standalone `prompt=create` starts user registration and must not be combined with other `prompt` values.

## Loopback-only dynamic client registration (`POST /register`)

Local OAuth and MCP clients that do not host a Client ID Metadata Document can register dynamically via RFC 7591:

- **Request:** `POST https://uts.kiloapps.io/register` with `Content-Type: application/json` (`<= 8 KiB`). This endpoint is for native and local clients and does not emit wildcard CORS headers.
- **Loopback redirect URIs only:** `redirect_uris` is required and must list `1` to `8` canonical `http:` loopback URIs on `127.0.0.1`, `[::1]`, or `localhost` (each `<= 512` characters, no fragment or credentials). Any non-loopback redirect URI (including `https:` or custom schemes) fails with `400 invalid_redirect_uri`. Ephemeral loopback ports are matched at `/authorize` per RFC 8252 §7.3.
- **Public PKCE clients only:** `token_endpoint_auth_method` must be `"none"` (when omitted, UTS defaults it to `"none"` rather than RFC 7591's `client_secret_basic` because UTS serves public clients only), and `client_secret` is rejected (`400 invalid_client_metadata`). `response_types` must be `["code"]`. Omitted `grant_types` defaults to `["authorization_code"]` per RFC 7591 §2; include `"refresh_token"` explicitly to receive rotating refresh tokens (`device_code` is not allowed).
- **Response & lifecycle:** Returns `201 Created` (`Cache-Control: no-store`) with a server-assigned `https://uts.kiloapps.io/oauth/dcr/<uuid>` `client_id`. Registration is rate-limited per network (`10/min` per IPv4 `/24` or IPv6 `/48`) with a service-side burst ceiling (`60/min` per instance). Unconsented registrations are pruned after ~24 hours; consented registrations are retained with their consent audit history and labeled as unverified local apps on the consent, confirm, and `/signin/apps` pages.

## Current limitations

- **OIDC scope subset.** UTS supports `openid` and `email` (`sub`, `email`, `email_verified`, `auth_time`, `amr`, `acr`, `nonce`, `at_hash`, `sid`), plus RP-Initiated Logout (`end_session_endpoint`) and Back-Channel Logout 1.0 (`backchannel_logout_supported: true`, `backchannel_logout_session_supported: true`, and signed `logout+jwt` notifications to a CIMD `backchannel_logout_uri`). It does not serve the `profile` scope, JWT request objects (`request`), or the `claims` request parameter.
- **Public clients only.** Dynamic client registration at `/register` accepts loopback-only public clients; there is no developer portal, no confidential third-party client, no `client_secret`, and no non-loopback DCR.
- **Third-party scopes.** Third-party clients can request `kilo-gateway:inference`, `kilo-gateway:profile.read`, `openid`, and `email` (with `openid`). Other gateway and account scopes belong to Kilo's own clients and return `invalid_scope`.
- **No DPoP for third-party clients.** Do not send a `DPoP` header or `dpop_jkt`. The discovery metadata does not advertise `dpop_signing_alg_values_supported` for third-party use.
- **No implicit or hybrid flow.** `response_type` must be `code`, and PKCE `S256` is mandatory.
- **A consent is a grant.** Withdrawing consent at `https://uts.kiloapps.io/signin/apps` ends the grant family. Refresh calls then answer `invalid_grant`, and issued access tokens stop working as the revocation reaches Kilo's services.

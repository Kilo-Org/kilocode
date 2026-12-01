import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from "node:crypto"
import { createServer } from "node:http"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"

const CLIENT = "kilo-cli"
const LOOPBACK = "127.0.0.1"
const CALLBACK = "/callback"
const SIGN_IN_TIMEOUT = 600_000
const HTTP_TIMEOUT = 10_000
const JWT = z.string().regex(/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/)
const get = {
  profile: { audience: "kilo-api", scope: "kilo-api:profile.read", path: "/api/profile" },
  models: { audience: "kilo-gateway", scope: "kilo-gateway:inference", path: "/api/v1/models" },
} as const
export type Resource = keyof typeof get

const locations = {
  production: {
    issuer: "https://uts.kiloapps.io",
    profile: "https://app.kilo.ai",
    models: "https://ai-gateway.kilo.ai",
  },
  staging: {
    issuer: "https://uts-staging.kiloapps.io",
    profile: "https://staging-app.kilo.ai",
    models: "https://staging-ai-gateway.kilo.ai",
  },
  development: { issuer: "http://localhost:8800", profile: "http://localhost:3000", models: "http://localhost:3010" },
} as const
const Environment = z.enum(["production", "staging", "development"])
export type Environment = z.infer<typeof Environment>
export function environment(input: string | undefined): Environment {
  const parsed = Environment.safeParse(input ?? "production")
  if (!parsed.success) throw new Error("Invalid KILO_CLI_UTS_ENVIRONMENT")
  return parsed.data
}

const scopeString = Object.values(get)
  .map((item) => item.scope)
  .join(" ")
const credential = z.string().regex(/^kilo_rt_[A-Za-z0-9_-]+$/)
const Identity = z.object({ sub: z.string().min(1), sid: z.string().uuid() })
export const Grant = Identity.extend({ refresh: credential, key: z.string().regex(/^[A-Za-z0-9_-]+$/) })
export type Grant = z.infer<typeof Grant>
const Access = z.object({
  access_token: JWT,
  expires_in: z.number().int().min(1).max(600),
  token_type: z.literal("Bearer"),
  scope: z.string(),
})
const TokenResponse = Access.extend({
  issued_tokens: z
    .array(Access.extend({ audience: z.string() }))
    .min(1)
    .max(2),
  refresh_token: credential.optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
})
const Claims = Identity.extend({
  iss: z.string(),
  env: Environment,
  aud: z.string(),
  client_id: z.literal(CLIENT),
  scope: z.string(),
  exp: z.number().int().positive(),
  org: z.never().optional(),
  act: z.never().optional(),
  req: z.never().optional(),
  bot_user: z.never().optional(),
})
const Device = z.object({
  device_code: z.string().regex(/^[A-Za-z0-9_-]+$/),
  user_code: z.string().regex(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/),
  verification_uri: z.string(),
  verification_uri_complete: z.string().optional(),
  expires_in: z.number().int().min(1).max(600),
  interval: z.number().int().min(1).max(600).default(5),
})
const Profile = z.object({ user: z.object({ email: z.string(), name: z.string().nullable() }) })
const Models = z.object({ data: z.array(z.object({ id: z.string().min(1) })) })
const Status = z.discriminatedUnion("active", [
  z.object({ active: z.literal(false) }),
  Identity.extend({
    active: z.literal(true),
    iss: z.string(),
    client_id: z.literal(CLIENT),
    token_type: z.literal("refresh_token"),
    exp: z.number().int().positive(),
  }),
])

class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super("Kilo sign-in request failed (HTTP " + status + ", " + code + ")")
  }
}

function checked<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data)
  if (!result.success) throw new Error("Invalid response from Kilo")
  return result.data
}

async function json(response: Response): Promise<unknown> {
  return response.json().catch(() => {
    throw new Error("Invalid response from Kilo")
  })
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("base64url")
}

function keyInfo(key: string) {
  const privateKey = createPrivateKey({ key: Buffer.from(key, "base64url"), type: "pkcs8", format: "der" })
  const jwk = createPublicKey(privateKey).export({ format: "jwk" })
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) throw new Error("Invalid Kilo device key")
  return { privateKey, jwk: { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } }
}

function proof(url: string, key: string) {
  const { privateKey, jwk } = keyInfo(key)
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url")
  const input =
    encode({ typ: "dpop+jwt", alg: "ES256", jwk }) +
    "." +
    encode({
      htu: url,
      htm: "POST",
      iat: Math.floor(Date.now() / 1000),
      jti: randomUUID(),
    })
  return (
    input +
    "." +
    sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")
  )
}

function tokenParams(targets: readonly Resource[]) {
  const params = new URLSearchParams({ scope: targets.map((target) => get[target].scope).join(" ") })
  for (const target of targets) params.append("resource", "urn:kilo:service:" + get[target].audience)
  return params
}

export function client(env: Environment, request: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  const where = locations[env]
  async function post(path: string, params: URLSearchParams, signal: AbortSignal, key?: string) {
    const url = where.issuer + path
    params.set("client_id", CLIENT)
    const response = await request(url, {
      method: "POST",
      body: params,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
      headers: key ? { DPoP: proof(url, key) } : undefined,
    })
    if (!response.ok) {
      const body = z
        .object({
          error: z.enum([
            "authorization_pending",
            "slow_down",
            "expired_token",
            "access_denied",
            "invalid_grant",
            "invalid_scope",
            "invalid_target",
            "invalid_dpop_proof",
            "temporarily_unavailable",
          ]),
        })
        .safeParse(await json(response).catch(() => undefined))
      throw new OAuthError(response.status, body.success ? body.data.error : "request_failed")
    }
    return response
  }

  async function tokens(params: URLSearchParams, targets: readonly Resource[], key: string, signal: AbortSignal) {
    const answer = checked(TokenResponse, await json(await post("/token", params, signal, key)))
    const first = answer.issued_tokens[0]
    if (
      answer.issued_tokens.length !== targets.length ||
      first?.access_token !== answer.access_token ||
      first.scope !== answer.scope ||
      first.expires_in !== answer.expires_in
    ) {
      throw new Error("Unexpected Kilo token selection")
    }
    const seen = new Set<string>()
    let identity: z.infer<typeof Identity> | undefined
    for (const issued of answer.issued_tokens) {
      const match = targets.find(
        (target) => get[target].scope === issued.scope && get[target].audience === issued.audience,
      )
      if (!match || seen.has(match)) throw new Error("Unexpected Kilo token selection")
      seen.add(match)
      // This checks issuer-delivered routing claims, not a signature; the receiving service verifies the signature.
      const claims = checked(
        Claims,
        JSON.parse(Buffer.from(issued.access_token.split(".")[1] ?? "", "base64url").toString()),
      )
      if (
        claims.iss !== where.issuer ||
        claims.env !== env ||
        claims.aud !== issued.audience ||
        claims.scope !== issued.scope ||
        claims.exp <= Date.now() / 1000 ||
        (identity && (claims.sub !== identity.sub || claims.sid !== identity.sid))
      ) {
        throw new Error("Unexpected Kilo token binding")
      }
      identity = claims
    }
    if (!identity) throw new Error("Missing Kilo token identity")
    return { answer, sub: identity.sub, sid: identity.sid }
  }

  async function acquire(
    kind: "browser" | "device",
    display: Display,
    open: (url: string) => Promise<unknown>,
    signal: AbortSignal,
  ) {
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const targets = ["profile", "models"] as const
    const code = kind === "browser" ? await loopback(where.issuer, key, targets, display, open, signal) : undefined
    let params: URLSearchParams
    if (code) {
      params = tokenParams(targets)
      params.set("grant_type", "authorization_code")
      params.set("code", code.code)
      params.set("code_verifier", code.verifier)
      params.set("redirect_uri", code.redirect)
    } else {
      const started = Date.now()
      const device = checked(
        Device,
        await json(await post("/device_authorization", new URLSearchParams({ scope: scopeString }), signal)),
      )
      const verify = where.issuer + "/device"
      if (
        device.verification_uri !== verify ||
        (device.verification_uri_complete !== undefined &&
          device.verification_uri_complete !== verify + "#user_code=" + device.user_code)
      ) {
        throw new Error("Unexpected Kilo device verification URL")
      }
      display({ kind: "device", url: verify, code: device.user_code })
      let interval = device.interval * 1000
      const expiresAt = started + device.expires_in * 1000
      for (;;) {
        const remaining = expiresAt - Date.now()
        if (remaining <= interval) throw new Error("Kilo device code expired")
        await sleep(interval, undefined, { signal })
        params = tokenParams(targets)
        params.set("grant_type", "urn:ietf:params:oauth:grant-type:device_code")
        params.set("device_code", device.device_code)
        try {
          return await complete(
            params,
            targets,
            key,
            AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, expiresAt - Date.now()))]),
          )
        } catch (error) {
          if (error instanceof OAuthError && error.status === 400 && error.code === "authorization_pending") continue
          if (
            error instanceof OAuthError &&
            (error.status === 400 || error.status === 429) &&
            error.code === "slow_down"
          ) {
            interval += 5_000
            continue
          }
          if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
            interval *= 2
            continue
          }
          throw error
        }
      }
    }
    return complete(params, targets, key, signal)
  }

  async function complete(
    params: URLSearchParams,
    targets: readonly Resource[],
    key: string,
    signal: AbortSignal,
  ): Promise<Grant> {
    const { answer, sub, sid } = await tokens(params, targets, key, signal)
    if (!answer.refresh_token || !answer.refresh_token_expires_in) throw new Error("Kilo did not issue a refresh grant")
    return { sub, sid, refresh: answer.refresh_token, key }
  }

  async function status(grant: Grant, signal: AbortSignal) {
    const result = checked(
      Status,
      await json(await post("/introspect", new URLSearchParams({ token: grant.refresh }), signal, grant.key)),
    )
    if (!result.active) return false
    if (
      result.iss !== where.issuer ||
      result.sid !== grant.sid ||
      result.sub !== grant.sub ||
      result.exp <= Date.now() / 1000
    ) {
      throw new Error("Unexpected Kilo grant binding")
    }
    return true
  }

  async function revoke(refresh: string, signal: AbortSignal) {
    const response = await post(
      "/revoke",
      new URLSearchParams({ token: refresh, token_type_hint: "refresh_token" }),
      signal,
    )
    if (response.status !== 200) throw new Error("Kilo did not acknowledge revocation")
  }

  async function read(target: Resource, grant: Grant, signal: AbortSignal) {
    const params = tokenParams([target])
    params.set("grant_type", "refresh_token")
    params.set("refresh_token", grant.refresh)
    const { answer, sub, sid } = await tokens(params, [target], grant.key, signal)
    if (
      answer.refresh_token !== undefined ||
      answer.refresh_token_expires_in !== undefined ||
      sub !== grant.sub ||
      sid !== grant.sid
    ) {
      throw new Error("Unexpected Kilo grant binding")
    }
    const response = await request(where[target] + get[target].path, {
      headers: { Authorization: "Bearer " + answer.access_token },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT)]),
    })
    if (!response.ok) throw new Error("Kilo " + target + " request failed (HTTP " + response.status + ")")
    // The public catalog shares this path; accepting it would mask a refused or unrecognized identity.
    const cache = response.headers
      .get("cache-control")
      ?.split(",")
      .map((value) => value.trim())
    if (target === "models" && (!cache?.includes("private") || !cache.includes("no-store"))) {
      throw new Error("Kilo did not return an authenticated model catalog")
    }
    const data = await json(response)
    return target === "profile" ? checked(Profile, data).user : checked(Models, data).data.map((model) => model.id)
  }

  return { acquire, status, revoke, read }
}

export type Display = (
  challenge: { kind: "browser"; url: string } | { kind: "device"; url: string; code: string },
) => void

type Callback = { kind: "code"; code: string } | { kind: "denied" }

async function loopback(
  issuer: string,
  key: string,
  targets: readonly Resource[],
  display: Display,
  open: (url: string) => Promise<unknown>,
  signal: AbortSignal,
) {
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(32).toString("base64url")
  const callback = Promise.withResolvers<Callback>()
  let consumed = false
  let host = ""
  const server = createServer((request, response) => {
    const params = request.url?.startsWith(CALLBACK + "?")
      ? new URLSearchParams(request.url.slice(CALLBACK.length + 1))
      : undefined
    const one = (name: string) => (params?.getAll(name).length === 1 ? params.get(name) : undefined)
    const code = one("code")
    const error = one("error")
    const matches =
      !consumed &&
      request.method === "GET" &&
      request.headers.host === host &&
      one("state") === state &&
      one("iss") === issuer
    const valid =
      matches &&
      ((code && /^[A-Za-z0-9_-]+$/.test(code) && !params?.has("error")) ||
        (error && /^[a-z_]+$/.test(error) && !params?.has("code")))
    response.writeHead(valid ? 200 : 400, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "close",
    })
    response.end(valid ? "Return to Kilo to finish signing in." : "Invalid Kilo sign-in callback.")
    if (valid) {
      consumed = true
      callback.resolve(code ? { kind: "code", code } : { kind: "denied" })
    }
  })
  const listening = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false))
    server.listen(0, LOOPBACK, () => resolve(true))
  })
  if (!listening) return undefined
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SIGN_IN_TIMEOUT)])
  try {
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Kilo callback listener has no port")
    host = LOOPBACK + ":" + address.port
    const redirect = "http://" + host + CALLBACK
    const params = tokenParams(targets)
    params.set("client_id", CLIENT)
    params.set("response_type", "code")
    params.set("redirect_uri", redirect)
    params.set("state", state)
    params.set("code_challenge", digest(verifier))
    params.set("code_challenge_method", "S256")
    params.set("dpop_jkt", digest(JSON.stringify(keyInfo(key).jwk)))
    const url = issuer + "/authorize?" + params.toString()
    display({ kind: "browser", url })
    const ready = Promise.withResolvers<Callback | undefined>()
    const abort = () =>
      ready.reject(new Error(signal.aborted ? "Kilo sign-in cancelled" : "Kilo browser sign-in expired"))
    if (deadline.aborted) abort()
    else {
      deadline.addEventListener("abort", abort, { once: true })
      void callback.promise.then(ready.resolve)
      void open(url).catch(() => ready.resolve(undefined))
    }
    const result = await ready.promise.finally(() => deadline.removeEventListener("abort", abort))
    if (!result) return undefined
    if (result.kind === "denied") throw new Error("Kilo browser sign-in was refused")
    return { code: result.code, redirect, verifier }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

// kilocode_change - new file
import { appendFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

const sts = "https://sts.kiloapps.io"
const uts = "https://uts.kiloapps.io"
const mintScope = "uts:bot-token.mint"
const gatewayScope = "kilo-gateway:inference"
const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

async function json(url, stage, bearer, fetcher, body) {
  const response = await fetcher(url, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`${stage} refused (${response.status})`)
  return response.json()
}

export async function exchange(kind, env, fetcher = fetch) {
  if (kind !== "bench" && kind !== "gateway") throw new Error("Unknown release smoke credential")
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new Error("Missing GitHub OIDC request environment")
  }
  const endpoint = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL)
  if (
    endpoint.protocol !== "https:" || endpoint.port || endpoint.username || endpoint.password || endpoint.hash ||
    !(endpoint.hostname === "token.actions.githubusercontent.com" || endpoint.hostname.endsWith(".actions.githubusercontent.com"))
  ) throw new Error("Unexpected GitHub OIDC request endpoint")
  endpoint.searchParams.set("audience", sts)
  const attestation = await json(endpoint, "GitHub OIDC", env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, fetcher)
  if (typeof attestation?.value !== "string" || !jwt.test(attestation.value)) {
    throw new Error("Invalid GitHub OIDC response")
  }
  if (kind === "bench") {
    const reply = await json(new URL("/v1/ci/kilo-bench-token", sts), "STS checkout exchange", attestation.value, fetcher, {})
    if (reply?.status !== "issued" || typeof reply.token !== "string" || !/^[A-Za-z0-9._-]{1,2048}$/.test(reply.token)) {
      throw new Error("Invalid STS checkout response")
    }
    return reply.token
  }
  const reply = await json(new URL("/v1/token", sts), "STS Gateway exchange", attestation.value, fetcher, {
    tokens: [{ audience: "uts", scope: mintScope }],
  })
  const service = Array.isArray(reply?.tokens) && reply.tokens.length === 1 ? reply.tokens[0] : null
  if (
    reply?.status !== "ok" || service?.status !== "issued" || service.audience !== "uts" ||
    service.scope !== mintScope || typeof service.token !== "string" || !jwt.test(service.token)
  ) throw new Error("STS refused the UTS bot mint authority")
  const grant = await json(new URL("/internal/bot-tokens", uts), "UTS Gateway exchange", service.token, fetcher, {
    audience: "kilo-gateway",
    scope: gatewayScope,
  })
  if (
    typeof grant?.access_token !== "string" || !jwt.test(grant.access_token) ||
    grant.token_type !== "Bearer" || grant.audience !== "kilo-gateway" || grant.scope !== gatewayScope ||
    !Number.isInteger(grant.expires_in) || grant.expires_in <= 0 || grant.expires_in > 1800
  ) throw new Error("Invalid UTS Gateway response")
  return grant.access_token
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const token = await exchange(process.argv[2], process.env)
    process.stdout.write(`::add-mask::${token}\n`)
    appendFileSync(process.env.GITHUB_OUTPUT, `token=${token}\n`)
  } catch {
    // Fetch and parser errors can contain credential-bearing bodies or URLs.
    console.error("::error::Release smoke credential exchange failed.")
    process.exitCode = 1
  }
}

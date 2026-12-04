// kilocode_change - new file
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

const sts = "https://sts.kiloapps.io"
const issuer = "https://uts.kiloapps.io"
const gateway = "https://ai-gateway.kilo.ai"
const scope = "kilo-gateway:inference"
const mintScope = "uts:bot-token.mint"
const tokenPattern = /^[\w-]+\.[\w-]+\.[\w-]+$/
const credentials = new Set(["ACTIONS_ID_TOKEN_REQUEST_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_URL"])
const chat = "/api/v1/chat/completions"
const models = "/api/v1/models"

function oidcEndpoint(value) {
  const url = new URL(value)
  if (
    url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
    !(url.hostname === "token.actions.githubusercontent.com" || url.hostname.endsWith(".actions.githubusercontent.com"))
  ) throw new Error("Unexpected GitHub OIDC request endpoint")
  url.searchParams.set("audience", sts)
  return url
}

async function jsonRequest(url, init, fetchImpl) {
  const response = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`CI inference exchange refused (${response.status})`)
  return response.json()
}

export function tokenSource(oidcUrl, requestToken, fetchImpl = fetch, now = Date.now) {
  const endpoint = oidcEndpoint(oidcUrl)
  if (!requestToken) throw new Error("Missing GitHub OIDC request credential")
  let cached
  let renewal
  async function exchange() {
    const id = await jsonRequest(endpoint, { headers: { authorization: `Bearer ${requestToken}` } }, fetchImpl)
    if (typeof id?.value !== "string" || !tokenPattern.test(id.value)) throw new Error("Invalid GitHub OIDC response")
    const service = await jsonRequest(new URL("/v1/token", sts), {
      method: "POST",
      headers: { authorization: `Bearer ${id.value}`, "content-type": "application/json" },
      body: JSON.stringify({ tokens: [{ audience: "uts", scope: mintScope }] }),
    }, fetchImpl)
    const credential = Array.isArray(service?.tokens) && service.tokens.length === 1 ? service.tokens[0] : null
    if (
      service?.status !== "ok" || credential?.status !== "issued" || credential.audience !== "uts" ||
      credential.scope !== mintScope || typeof credential.token !== "string" || !tokenPattern.test(credential.token)
    ) throw new Error("STS refused the CI bot mint authority")
    const started = now()
    const grant = await jsonRequest(new URL("/internal/bot-tokens", issuer), {
      method: "POST",
      headers: { authorization: `Bearer ${credential.token}`, "content-type": "application/json" },
      body: JSON.stringify({ audience: "kilo-gateway", scope }),
    }, fetchImpl)
    if (
      typeof grant?.access_token !== "string" || !tokenPattern.test(grant.access_token) ||
      grant.audience !== "kilo-gateway" || grant.token_type !== "Bearer" || grant.scope !== scope ||
      !Number.isInteger(grant.expires_in) || grant.expires_in <= 30 || grant.expires_in > 600
    ) throw new Error("Invalid UTS CI token response")
    cached = { token: grant.access_token, renewAt: started + (grant.expires_in - 30) * 1000 }
    return cached.token
  }
  return async () => {
    if (cached && now() < cached.renewAt) return cached.token
    renewal ??= exchange().finally(() => { renewal = undefined })
    return renewal
  }
}

export async function listen(token, fetchImpl = fetch) {
  const server = createServer(async (req, res) => {
    const isChat = req.method === "POST" && req.url === chat
    if (!isChat && !(req.method === "GET" && req.url === models)) {
      res.writeHead(404).end()
      return
    }
    const cancel = new AbortController()
    res.once("close", () => cancel.abort())
    try {
      const headers = isChat
        ? { authorization: `Bearer ${await token()}`, "content-type": "application/json" }
        : {}
      const upstream = await fetchImpl(new URL(isChat ? chat : models, gateway), {
        method: req.method,
        headers,
        ...(isChat ? { body: req, duplex: "half" } : {}),
        redirect: "error",
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(600_000)]),
      })
      if (!upstream.ok) {
        await upstream.body?.cancel()
        res.writeHead(upstream.status, { "content-type": "application/json" }).end(JSON.stringify({
          error: { message: `CI Gateway request failed (${upstream.status})` },
        }))
        return
      }
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") || "application/json" })
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res)
      else res.end()
    } catch {
      if (cancel.signal.aborted) return
      if (res.headersSent) res.destroy()
      else res.writeHead(502).end("CI inference unavailable")
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return server
}

async function supervise(program, args, env) {
  const child = program === "kilo"
    ? spawn(process.execPath, [fileURLToPath(new URL("./container.mjs", import.meta.url)), ...args], { env, stdio: "inherit" })
    : spawn(program, args, { env, stdio: "inherit" })
  const forward = (signal) => child.kill(signal)
  process.once("SIGTERM", forward)
  process.once("SIGINT", forward)
  try {
    const [code] = await once(child, "exit")
    process.exitCode = code ?? 1
  } finally {
    process.off("SIGTERM", forward)
    process.off("SIGINT", forward)
  }
}

async function main() {
  const [program, ...args] = process.argv.slice(2)
  if (!program || process.env.GITHUB_REPOSITORY !== "Kilo-Org/kilocode" || process.env.GITHUB_REF !== "refs/heads/main") {
    throw new Error("CI inference requires a trusted main job")
  }
  const source = process.env.CI_INFERENCE_SOURCE || "legacy"
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !credentials.has(key)))
  delete env.CI_INFERENCE_ORIGIN
  env.CI_INFERENCE_SOURCE = source
  env.CI_INFERENCE_ISOLATED = "1"
  if (source === "legacy") {
    for (const key of credentials) delete process.env[key]
    await supervise(program, args, env)
    return
  }
  if (source !== "org-bot") throw new Error("Unknown CI inference source")
  delete env.KILO_API_KEY
  delete env.KILO_ORG_ID
  const token = tokenSource(process.env.ACTIONS_ID_TOKEN_REQUEST_URL, process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
  for (const key of credentials) delete process.env[key]
  const server = await listen(token)
  try {
    env.CI_INFERENCE_ORIGIN = `http://127.0.0.1:${server.address().port}`
    await supervise(program, args, env)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Could not start the trusted CI inference broker")
    process.exitCode = 1
  })
}

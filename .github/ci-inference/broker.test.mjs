// kilocode_change - new file
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { Readable } from "node:stream"
import test from "node:test"
import { listen, tokenSource } from "./broker.mjs"
import { fileURLToPath } from "node:url"

const sts = "https://sts.kiloapps.io"
const issuer = "https://uts.kiloapps.io"
const scope = "kilo-gateway:inference"
const mintScope = "uts:bot-token.mint"
const oidc = "https://runner.actions.githubusercontent.com/id?job=1"

function exchangeFixture({ invalid = false } = {}) {
  let time = 10_000
  const exchanges = []
  const capability = "fixture-request-capability"
  const issue = tokenSource(oidc, capability, async (url, init) => {
    assert.equal(init.redirect, "error")
    const sequence = exchanges.length + 1
    if (url.origin === sts) {
      assert.equal(url.pathname, "/v1/token")
      assert.equal(init.headers.authorization, `Bearer fixture.github.${sequence}`)
      assert.deepEqual(JSON.parse(init.body), { tokens: [{ audience: "uts", scope: mintScope }] })
      return Response.json({ status: "ok", tokens: [{ status: "issued", audience: "uts", scope: mintScope, token: `fixture.sts.${sequence}` }] })
    }
    if (url.origin === issuer) {
      assert.equal(url.pathname, "/internal/bot-tokens")
      assert.equal(init.headers.authorization, `Bearer fixture.sts.${sequence}`)
      assert.deepEqual(JSON.parse(init.body), { audience: "kilo-gateway", scope })
      exchanges.push(sequence)
      return Response.json({
        access_token: `fixture.uts.${sequence}`,
        audience: "kilo-gateway",
        token_type: "Bearer",
        scope: invalid ? "unexpected" : scope,
        expires_in: 600,
      })
    }
    assert.equal(url.hostname, "runner.actions.githubusercontent.com")
    assert.equal(url.searchParams.get("audience"), sts)
    assert.equal(url.searchParams.get("job"), "1")
    assert.equal(init.headers.authorization, `Bearer ${capability}`)
    return Response.json({ value: `fixture.github.${sequence}` })
  }, () => time)
  return { issue, exchanges, advance(ms) { time += ms } }
}

test("same-run renewal uses fresh OIDC and deduplicates requests, never serving the expired bearer", async () => {
  const { issue, exchanges, advance } = exchangeFixture()
  assert.deepEqual(await Promise.all([issue(), issue(), issue()]), Array(3).fill("fixture.uts.1"))
  advance(569_999)
  assert.equal(await issue(), "fixture.uts.1")
  advance(1)
  assert.deepEqual(await Promise.all([issue(), issue()]), ["fixture.uts.2", "fixture.uts.2"])
  assert.deepEqual(exchanges, [1, 2])
})

test("only the exact chat POST carries a grant; catalog is anonymous and other paths never leave loopback", async (t) => {
  const requests = []
  let tokenReads = 0
  const server = await listen(async () => {
    tokenReads++
    return "fixture-uts"
  }, async (url, init) => {
    const body = init.body ? await new Response(Readable.toWeb(init.body)).text() : ""
    requests.push({ origin: url.origin, path: url.pathname, method: init.method, headers: init.headers, body })
    assert.equal(init.redirect, "error")
    if (init.method === "POST") return new Response("data: test\n\n", { headers: { "content-type": "text/event-stream" } })
    return Response.json({ data: [] })
  })
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  assert.equal((await fetch(`${origin}/api/v1/chat/completions`)).status, 404)
  assert.equal((await fetch(`${origin}/api/v1/responses`, { method: "POST" })).status, 404)
  assert.equal((await fetch(`${origin}/api/v1/chat/completions?target=foreign`, { method: "POST" })).status, 404)
  assert.equal((await fetch(`${origin}/api/v1/models`)).status, 200)
  const body = JSON.stringify({ messages: [{ role: "user", content: "synthetic" }], stream: true })
  const chat = await fetch(`${origin}/api/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer agent-supplied", "x-kilocode-organizationid": "foreign" },
    body,
  })
  assert.equal(chat.headers.get("content-type"), "text/event-stream")
  assert.equal(await chat.text(), "data: test\n\n")
  assert.equal(tokenReads, 1)
  assert.deepEqual(requests, [
    { origin: "https://ai-gateway.kilo.ai", path: "/api/v1/models", method: "GET", headers: {}, body: "" },
    {
      origin: "https://ai-gateway.kilo.ai", path: "/api/v1/chat/completions", method: "POST", body,
      headers: { authorization: "Bearer fixture-uts", "content-type": "application/json" },
    },
  ])
})

test("an invalid exchange fails closed instead of calling Gateway with the agent's bearer", async (t) => {
  const { issue } = exchangeFixture({ invalid: true })
  let requests = 0
  const server = await listen(issue, async () => { requests++; throw new Error("unexpected Gateway request") })
  t.after(() => server.close())
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/chat/completions`, { method: "POST" })
  assert.equal(response.status, 502)
  assert.equal(requests, 0)
})

test("unset source remains legacy but never hands GitHub OIDC authority to the child", () => {
  const entry = fileURLToPath(new URL("./broker.mjs", import.meta.url))
  const child = `process.stdout.write(JSON.stringify({
    legacy: process.env.KILO_API_KEY,
    origin: process.env.CI_INFERENCE_ORIGIN,
    oidc: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    request: process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    isolated: process.env.CI_INFERENCE_ISOLATED,
  }))`
  const env = {
    GITHUB_REPOSITORY: "Kilo-Org/kilocode",
    GITHUB_REF: "refs/heads/main",
    KILO_API_KEY: "synthetic-legacy-key",
    CI_INFERENCE_ORIGIN: "http://127.0.0.1:1",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "synthetic-oidc-capability",
    ACTIONS_ID_TOKEN_REQUEST_URL: oidc,
  }
  const run = (overrides) => spawnSync(process.execPath, [entry, process.execPath, "-e", child], {
    env: { ...env, ...overrides }, encoding: "utf8",
  })
  const accepted = run({})
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.deepEqual(JSON.parse(accepted.stdout), { legacy: "synthetic-legacy-key", isolated: "1" })
  for (const bad of [{ GITHUB_REF: "refs/heads/fork" }, { CI_INFERENCE_SOURCE: "ORG-BOT" }]) {
    assert.equal(run(bad).status, 1)
  }
})

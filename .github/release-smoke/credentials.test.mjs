// kilocode_change - new file
import assert from "node:assert/strict"
import { test } from "node:test"
import { exchange } from "./credentials.mjs"

const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/oidc?api-version=2&audience=wrong",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "fixture-runner-credential",
  KILO_API_KEY: "fixture-unused-key",
  BENCH_GITHUB_TOKEN: "fixture-unused-pat",
}
const oidc = { value: "fixture.oidc.token" }
const service = {
  status: "ok",
  tokens: [{ status: "issued", audience: "uts", scope: "uts:bot-token.mint", token: "fixture.service.token" }],
}
function standIn(...answers) {
  const requests = []
  return {
    requests,
    async fetch(url, init) {
      requests.push({
        url: url.href,
        bearer: init.headers.authorization,
        body: init.body === undefined ? undefined : JSON.parse(init.body),
        redirect: init.redirect,
      })
      assert.ok(answers.length, "unexpected additional credential request")
      const answer = answers.shift()
      return answer instanceof Response ? answer : Response.json(answer)
    },
  }
}
const githubRequest = {
  url: "https://pipelines.actions.githubusercontent.com/oidc?api-version=2&audience=https%3A%2F%2Fsts.kiloapps.io",
  bearer: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`,
  body: undefined,
  redirect: "error",
}

test("returns the installation credential without sending it or any repo secret to another service", async () => {
  const { requests, fetch } = standIn(oidc, { status: "issued", token: "fixture-installation-token" })
  assert.equal(await exchange("bench", env, fetch), "fixture-installation-token")
  assert.deepEqual(requests, [githubRequest, {
    url: "https://sts.kiloapps.io/v1/ci/kilo-bench-token",
    bearer: "Bearer fixture.oidc.token",
    body: {},
    redirect: "error",
  }])
})

test("asks STS for only the UTS mint scope and returns only the fixture bot inference grant", async () => {
  const { requests, fetch } = standIn(oidc, service, {
    access_token: "fixture.gateway.token",
    token_type: "Bearer",
    audience: "kilo-gateway",
    scope: "kilo-gateway:inference",
    expires_in: 1800,
  })
  assert.equal(await exchange("gateway", env, fetch), "fixture.gateway.token")
  assert.deepEqual(requests, [githubRequest, {
    url: "https://sts.kiloapps.io/v1/token",
    bearer: "Bearer fixture.oidc.token",
    body: { tokens: [{ audience: "uts", scope: "uts:bot-token.mint" }] },
    redirect: "error",
  }, {
    url: "https://uts.kiloapps.io/internal/bot-tokens",
    bearer: `Bearer ${service.tokens[0].token}`,
    body: { audience: "kilo-gateway", scope: "kilo-gateway:inference" },
    redirect: "error",
  }])
})

test("neither legacy secret can rescue a missing OIDC credential or a forbidden endpoint", async () => {
  const { requests, fetch } = standIn()
  await assert.rejects(exchange("gateway", { ...env, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" }, fetch), /Missing GitHub OIDC/)
  await assert.rejects(exchange("bench", { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: "https://not-actions.example" }, fetch), /Unexpected GitHub OIDC/)
  assert.deepEqual(requests, [])
})

test("fails closed on a denied STS mint and does not send anything to UTS", async () => {
  const { requests, fetch } = standIn(oidc, {
    status: "ok",
    tokens: [{ status: "denied", audience: "uts", scope: "uts:bot-token.mint" }],
  })
  await assert.rejects(exchange("gateway", env, fetch), /STS refused/)
  assert.equal(requests.length, 2)
})

test("refuses an unsafe checkout output and a Gateway grant outside the allowed lifetime", async () => {
  const bench = standIn(oidc, { status: "issued", token: "fixture\nnot-one-output" })
  await assert.rejects(exchange("bench", env, bench.fetch), /Invalid STS checkout response/)
  const gateway = standIn(oidc, service, {
    access_token: "fixture.gateway.token",
    token_type: "Bearer",
    audience: "kilo-gateway",
    scope: "kilo-gateway:inference",
    expires_in: 1801,
  })
  await assert.rejects(exchange("gateway", env, gateway.fetch), /Invalid UTS Gateway response/)
})

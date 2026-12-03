import { AccountError, HostedScopes, type HostedScope } from "@/kilocode/account/uts"
import { provider } from "@/kilocode/session-hosting/kilo-cloud"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../../lib/effect"
import { testAccount, testHostedEnv } from "./hosted-account-fixture"

const it = testEffect(Layer.empty)
const worker = "http://127.0.0.1:8794"
const web = "http://127.0.0.1:3000"
const org = "22222222-2222-4222-8222-222222222222"

function client(mint: (scope: HostedScope) => Promise<string>) {
  const calls: Array<{ url: string; auth: string | null; organization: string | null }> = []
  const cloud = provider({
    env: testHostedEnv(worker, web, org),
    account: async () => ({ userID: "fixture", ingestOwner: "fixture-owner", signal: new AbortController().signal, check() {}, hold: () => () => {}, credential: mint }),
    fetch: Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      calls.push({ url: String(url), auth: h.get("authorization"), organization: h.get("x-kilocode-organizationid") })
      return String(url).startsWith(web)
        ? Response.json({ result: { data: { integrationInstalled: false, repositories: [] } } })
        : Response.json([])
    }, { preconnect() {} }),
  })
  return { cloud, calls }
}

it.effect("sends the Worker read and Web repository credentials only to their own audience", () =>
  Effect.gen(function* () {
    const { cloud, calls } = client(async (scope) => scope)
    expect(yield* cloud.list()).toEqual({ items: [] })
    const repo = yield* cloud.listWorkspaceRepositoryCatalog!({ personal: true })
    expect(repo.repositories).toEqual([])
    expect(calls).toEqual([
      { url: `${worker}/kilo/session`, auth: `Bearer ${HostedScopes.read}`, organization: org },
      {
        url: `${web}/api/trpc/cloudAgentNext.listGitHubRepositories?input=%7B%22forceRefresh%22%3Afalse%7D`,
        auth: `Bearer ${HostedScopes.repositories}`,
        organization: null,
      },
    ])
  }),
)

it.effect("prompts for managed sign-in without sending a configured legacy key", () =>
  Effect.gen(function* () {
    const cloud = provider({
      env: { ...testHostedEnv(worker, web), KILO_API_KEY: "legacy" },
      account: testAccount(undefined),
      fetch: Object.assign(async () => { throw new Error("must not dispatch") }, { preconnect() {} }),
    })
    expect(yield* cloud.list().pipe(Effect.flip)).toMatchObject({
      code: "signed_out", retryable: false, message: expect.stringContaining("Sign in to Kilo"),
    })
  }),
)

it.effect("a temporary mint failure can retry without dispatching with a stale credential", () =>
  Effect.gen(function* () {
    let attempts = 0
    const { cloud, calls } = client(async (scope) => {
      if (++attempts === 1) throw new AccountError("issuer unavailable")
      return scope
    })
    expect(yield* cloud.list().pipe(Effect.flip)).toMatchObject({ code: "auth_unavailable", retryable: true })
    expect(calls).toEqual([])
    expect(yield* cloud.list()).toEqual({ items: [] })
    expect(calls.map((call) => call.auth)).toEqual([`Bearer ${HostedScopes.read}`])
  }),
)

it.effect("a refused scope tells the caller to check access without dispatching", () =>
  Effect.gen(function* () {
    const { cloud, calls } = client(async () => { throw new AccountError("refused", "denied") })
    expect(yield* cloud.list().pipe(Effect.flip)).toMatchObject({
      code: "unauthorized", retryable: false, message: expect.stringContaining("permissions"),
    })
    expect(calls).toEqual([])
  }),
)

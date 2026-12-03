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

function client(mint: (scope: HostedScope) => Promise<string>, organizationID?: string) {
  const calls: Array<{ url: string; auth: string | null; organization: string | null }> = []
  const loads: string[] = []
  const cloud = provider({
    env: testHostedEnv(worker, web, organizationID),
    account: async () => {
      loads.push("account")
      return { userID: "fixture", ingestOwner: "fixture-owner", signal: new AbortController().signal, check() {}, hold: () => () => {}, credential: mint }
    },
    fetch: Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers)
      calls.push({ url: String(url), auth: h.get("authorization"), organization: h.get("x-kilocode-organizationid") })
      return String(url).startsWith(web)
        ? Response.json({ result: { data: { integrationInstalled: false, repositories: [] } } })
        : Response.json([])
    }, { preconnect() {} }),
  })
  return { cloud, calls, loads }
}

it.effect("sends the Worker read and Web repository credentials only to their own audience", () =>
  Effect.gen(function* () {
    const { cloud, calls } = client(async (scope) => scope)
    expect(yield* cloud.list()).toEqual({ items: [] })
    const repo = yield* cloud.listWorkspaceRepositoryCatalog!({ personal: true })
    expect(repo.repositories).toEqual([])
    expect(calls).toEqual([
      { url: `${worker}/kilo/session`, auth: `Bearer ${HostedScopes.read}`, organization: null },
      {
        url: `${web}/api/trpc/cloudAgentNext.listGitHubRepositories?input=%7B%22forceRefresh%22%3Afalse%7D`,
        auth: `Bearer ${HostedScopes.repositories}`,
        organization: null,
      },
    ])
  }),
)

it.effect("refuses an organization-selected hosted action before any account read, mint or Cloud request", () =>
  Effect.gen(function* () {
    const minted: HostedScope[] = []
    const mint = async (scope: HostedScope) => {
      minted.push(scope)
      return scope
    }
    // The organization selected by configuration, then by the request itself.
    for (const [{ cloud, calls, loads }, input] of [
      [client(mint, org), {}],
      [client(mint), { organizationID: org }],
    ] as const) {
      const refused = yield* cloud.list(input).pipe(Effect.flip)
      expect(refused).toMatchObject({
        code: "organization_sign_in_required",
        retryable: false,
        message: expect.stringContaining("Organization hosted sessions need an organization sign-in"),
      })
      expect({ calls, loads }).toEqual({ calls: [], loads: [] })
    }
    expect(minted).toEqual([])

    // A personal action selects the managed UTS path and mints for its own scope.
    const { cloud, calls } = client(mint)
    expect(yield* cloud.list()).toEqual({ items: [] })
    expect(minted).toEqual([HostedScopes.read])
    expect(calls.map((call) => [call.auth, call.organization])).toEqual([[`Bearer ${HostedScopes.read}`, null]])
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

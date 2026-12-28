import {
  AccountError,
  HostedOrganizationRepositoryScope,
  HostedScopes,
  type HostedCredentialScope,
} from "@/kilocode/account/uts"
import { provider } from "@/kilocode/session-hosting/kilo-cloud"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../../lib/effect"
import { testAccount, testHostedEnv } from "./hosted-account-fixture"

const it = testEffect(Layer.empty)
const worker = "http://127.0.0.1:8794"
const web = "http://127.0.0.1:3000"
const org = "22222222-2222-4222-8222-222222222222"

function client(mint: (scope: HostedCredentialScope) => Promise<string>, organizationID?: string, selected?: string) {
  const calls: Array<{ url: string; auth: string | null; organization: string | null }> = []
  const loads: Array<{ personal?: boolean }> = []
  const cloud = provider({
    env: testHostedEnv(worker, web, organizationID),
    account: async (options) => {
      loads.push(options ?? {})
      return {
        userID: "fixture",
        ...(!options?.personal && selected ? { organizationID: selected } : {}),
        ingestOwner: "fixture-owner",
        signal: new AbortController().signal,
        check() {},
        hold: () => () => {},
        credential: mint,
      }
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

it.effect("binds matching organizations, rejects mismatches, and preserves explicit Personal", () =>
  Effect.gen(function* () {
    const minted: HostedCredentialScope[] = []
    const mint = async (scope: HostedCredentialScope) => {
      minted.push(scope)
      return scope
    }
    // The organization selected by configuration, then by the request itself.
    for (const [{ cloud, calls, loads }, input] of [
      [client(mint, org, org), {}],
      [client(mint, undefined, org), { organizationID: org }],
    ] as const) {
      expect(yield* cloud.list(input)).toEqual({ items: [] })
      expect(loads).toEqual([{ personal: false }])
      expect(calls.map((call) => [call.auth, call.organization])).toEqual([[`Bearer ${HostedScopes.read}`, org]])
    }
    expect(minted).toEqual([HostedScopes.read, HostedScopes.read])

    const other = "33333333-3333-4333-8333-333333333333"
    const mismatch = client(mint, undefined, org)
    expect(yield* mismatch.cloud.list({ organizationID: other }).pipe(Effect.flip)).toMatchObject({
      code: "organization_mismatch",
      retryable: false,
      message: expect.stringContaining(`Requested organization ${other}`),
    })
    expect({ calls: mismatch.calls, loads: mismatch.loads }).toEqual({ calls: [], loads: [{ personal: false }] })
    expect(minted).toEqual([HostedScopes.read, HostedScopes.read])

    const personal = client(mint, org, org)
    expect(yield* personal.cloud.listWorkspaceRepositoryCatalog!({ personal: true })).toMatchObject({
      repositories: [],
    })
    expect(personal.loads).toEqual([{ personal: true }])
    expect(personal.calls.map((call) => [call.auth, call.organization])).toEqual([
      [`Bearer ${HostedScopes.repositories}`, null],
    ])

    const repositories = client(mint, org, org)
    expect(yield* repositories.cloud.listWorkspaceRepositoryCatalog!({})).toMatchObject({ repositories: [] })
    expect(repositories.calls.map((call) => [call.auth, call.organization])).toEqual([
      [`Bearer ${HostedOrganizationRepositoryScope}`, org],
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

it.effect("keeps requested organizations signed out when the managed account is inactive or expired", () =>
  Effect.gen(function* () {
    for (const reason of ["inactive", "expired"] as const) {
      const calls: string[] = []
      const cloud = provider({
        env: testHostedEnv(worker, web),
        account: async () => {
          throw new AccountError("Kilo managed account operation failed", reason)
        },
        fetch: Object.assign(async (request: RequestInfo | URL) => {
          calls.push(String(request))
          return Response.json([])
        }, { preconnect() {} }),
      })
      expect(yield* cloud.list({ organizationID: org }).pipe(Effect.flip)).toMatchObject({
        code: "signed_out",
        retryable: false,
        message: "Sign in to Kilo to use hosted sessions",
      })
      expect(calls).toEqual([])
    }
  }),
)

it.effect("maps a wrong-organization credential binding to a terminal mismatch", () =>
  Effect.gen(function* () {
    const { cloud, calls } = client(async () => {
      throw new AccountError("Kilo issued a hosted credential for a different organization", "account_mismatch")
    }, undefined, org)
    expect(yield* cloud.list({ organizationID: org }).pipe(Effect.flip)).toMatchObject({
      code: "organization_mismatch",
      retryable: false,
      status: 409,
    })
    expect(calls).toEqual([])
  }),
)

it.effect("preserves nested repository organization mismatches without masking ordinary forbidden access", () =>
  Effect.gen(function* () {
    for (const [message, expected] of [
      ["organization_mismatch", { code: "organization_mismatch", status: 403 }],
      [
        "Forbidden",
        {
          code: "unauthorized",
          reason: "hosted_workspace_repository_access_denied",
          status: 403,
        },
      ],
    ] as const) {
      const cloud = provider({
        env: testHostedEnv(worker, web),
        account: testAccount(HostedOrganizationRepositoryScope, "local-fixture-user", org),
        fetch: Object.assign(
          async () => Response.json({ error: { message, data: { code: "FORBIDDEN" } } }, { status: 403 }),
          { preconnect() {} },
        ),
      })
      expect(yield* cloud.listWorkspaceRepositoryCatalog!({ organizationID: org }).pipe(Effect.flip)).toMatchObject(
        expected,
      )
    }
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

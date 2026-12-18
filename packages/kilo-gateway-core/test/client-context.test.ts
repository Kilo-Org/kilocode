import { expect, spyOn, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { KiloClientContext } from "../src/index.js"

const { invalidateClientContext, resolveClientContext } = KiloClientContext

const organization = { id: "org-a", name: "Acme", role: "member" }
const enrollment = { id: organization.id, managed: true }
const profile = {
  user: { id: "account-a", name: "Example User", email: "me@example.test", image: "" },
  hasPersonalAccount: true,
}
const available = { status: "available", organizations: [enrollment], lockedOrganizationId: null }

function serve(fetch: (req: Request) => Response | Promise<Response>, token = randomUUID()) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })
  return {
    input: { origin: server.url.origin, token },
    [Symbol.dispose]: () => {
      invalidateClientContext(token)
      void server.stop(true)
    },
  }
}

test("opts in on the trusted origin and independently parses picker and enrollment", async () => {
  const requests: { method: string; url: string; authorization: string | null; scope: string | null }[] = []
  using api = serve((req) => {
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.get("authorization"),
      scope: req.headers.get("x-kilocode-organizationid"),
    })
    return Response.json({
      ...profile,
      organizations: [organization],
      selectedOrganizationId: organization.id,
      clientContext: { ...available, organizations: [{ id: organization.id, managed: false }] },
    })
  })

  expect(await resolveClientContext(api.input)).toMatchObject({
    state: { ...available, organizations: [{ id: organization.id, managed: false }], hasPersonalAccount: true },
    account: profile.user.id,
    profile: { email: profile.user.email, name: profile.user.name, organizations: [organization] },
  })
  const scoped = await resolveClientContext({ ...api.input, scope: organization.id.toUpperCase() })
  expect(scoped.state.status).toBe("available")
  expect(requests.map((req) => [req.method, req.url, req.authorization])).toEqual(
    Array.from({ length: 2 }, () => [
      "GET",
      `${api.input.origin}/api/profile?client_context=v1`,
      `Bearer ${api.input.token}`,
    ]),
  )
  expect(requests.map((req) => req.scope)).toEqual([null, organization.id])
})

test.each(["available", "access_blocked"] as const)("preserves a %s lock absent from the picker", async (status) => {
  const context = {
    ...available,
    lockedOrganizationId: organization.id,
    lockedOrganization: { name: organization.name, status },
  }
  using api = serve(() => Response.json({ ...profile, clientContext: context }))
  const result = await resolveClientContext(api.input)
  expect(result.state as unknown).toEqual({ ...context, hasPersonalAccount: true })
  expect(result.profile?.organizations).toBeUndefined()
})

test("accepts a verified account even when profile display fields are missing", async () => {
  using api = serve(() =>
    Response.json({ ...profile, user: { id: profile.user.id, email: null }, clientContext: available }),
  )
  expect(await resolveClientContext(api.input)).toMatchObject({
    state: { status: "available" },
    account: profile.user.id,
    profile: { email: "" },
  })
})

test("does not project target identity on locked_elsewhere or a scoped conflict", async () => {
  const organizations = [{ id: organization.id, name: organization.name, extra: "not projected" }]
  const error = "Cloud conflict guidance naming Acme"
  using api = serve((req) => {
    if (req.headers.get("x-kilocode-organizationid") === "elsewhere") {
      return Response.json({
        ...profile,
        organizations,
        clientContext: { status: "locked_elsewhere", lockedOrganizationId: organization.id, organizations },
      })
    }
    return Response.json({ code: "ORGANIZATION_LOCK_CONFLICT", error, organizations }, { status: 409 })
  })
  expect(await resolveClientContext({ ...api.input, scope: "elsewhere" })).toStrictEqual({
    state: { status: "locked_elsewhere", reason: "locked_elsewhere", message: expect.any(String) },
    expiresAt: expect.any(Number),
  })
  const scoped = (await resolveClientContext({ ...api.input, scope: "scoped" })).state
  expect(scoped).toStrictEqual({
    status: "conflict",
    reason: "lock_conflict",
    message: expect.any(String),
  })
  expect(scoped).not.toMatchObject({ message: error })
  expect((await resolveClientContext(api.input)).state).toStrictEqual({
    status: "conflict",
    reason: "lock_conflict",
    message: error,
    organizations: [{ id: organization.id, name: organization.name }],
  })
})

test.each([401, 403])("maps HTTP %i to a single actionable credential refusal", async (status) => {
  let calls = 0
  using api = serve(() => {
    calls++
    return Response.json({ error: "delegated access denied" }, { status })
  })
  const result = await resolveClientContext(api.input)
  expect(result.state).toMatchObject({
    status: "unavailable",
    reason: "credential_rejected",
    message: expect.any(String),
  })
  expect(result.account).toBeUndefined()
  expect(calls).toBe(1)
})

test.each([
  ["legacy response", profile],
  ["unknown status", { ...profile, clientContext: { status: "new" } }],
  ["missing account identity", { ...profile, user: { email: profile.user.email }, clientContext: available }],
  ["missing personal-account flag", { user: profile.user, clientContext: available }],
  ["duplicate enrollment", { ...profile, clientContext: { ...available, organizations: [enrollment, enrollment] } }],
  [
    "invalid enrollment",
    { ...profile, clientContext: { ...available, organizations: [{ id: organization.id, managed: 1 }] } },
  ],
  ["missing lock", { ...profile, clientContext: { ...available, lockedOrganizationId: organization.id } }],
  ["contradictory lock", { ...profile, clientContext: { ...available, lockedOrganization: { status: "available" } } }],
])("rejects %s without trying the legacy profile", async (_, data) => {
  let calls = 0
  using api = serve(() => {
    calls++
    return Response.json(data)
  })
  expect((await resolveClientContext(api.input)).state).toMatchObject({
    status: "unavailable",
    reason: "context_invalid",
  })
  expect(calls).toBe(1)
})

test("rejects malformed origins, bearer values and scopes without sending credentials", async () => {
  const fetcher = spyOn(globalThis, "fetch")
  try {
    const origin = "https://account.example.test"
    for (const bad of [
      "not a URL",
      `http://account.example.test`,
      `${origin}/path`,
      `${origin}#`,
      `${origin}?`,
      `${origin}\n`,
      "https://user:secret@account.example.test",
    ]) {
      expect((await resolveClientContext({ origin: bad, token: "token" })).state).toMatchObject({
        reason: "context_invalid",
      })
    }
    for (const token of ["", "first second", "first\nsecond", "first\0second", "token\n"]) {
      expect((await resolveClientContext({ origin, token })).state).toMatchObject({ reason: "context_invalid" })
    }
    expect((await resolveClientContext({ origin, token: "token", scope: "org\n" })).state).toMatchObject({
      reason: "context_invalid",
    })
    expect((await resolveClientContext({ origin, token: "token", scope: "org\r\n" })).state).toMatchObject({
      reason: "context_invalid",
    })
    expect(fetcher).not.toHaveBeenCalled()
  } finally {
    fetcher.mockRestore()
  }
})

test("does not follow redirects", async () => {
  let calls = 0
  using target = serve(() => {
    calls++
    return Response.json({ ...profile, clientContext: available })
  })
  using api = serve(() => Response.redirect(target.input.origin, 307))
  expect((await resolveClientContext(api.input)).state).toMatchObject({ reason: "context_invalid" })
  expect(calls).toBe(0)
})

test("rejects unexpected organizations in a scoped available response", async () => {
  using api = serve(() => Response.json({ ...profile, clientContext: available }))
  expect((await resolveClientContext({ ...api.input, scope: "org-b" })).state).toMatchObject({
    reason: "context_invalid",
  })
})

test("rejects an oversized profile response", async () => {
  using api = serve(() => Response.json({ ...profile, unused: "a".repeat(256 * 1024), clientContext: available }))
  expect((await resolveClientContext(api.input)).state).toMatchObject({ reason: "context_invalid" })
})

test("a request deadline aborts the response read, and a fresh attempt can succeed", async () => {
  const started = Promise.withResolvers<void>()
  const abort = new AbortController()
  let calls = 0
  using api = serve(() => {
    calls++
    if (calls > 1) return Response.json({ ...profile, clientContext: available })
    return new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode("{"))
          started.resolve()
        },
      }),
    )
  })
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValueOnce(abort.signal)
  try {
    const result = resolveClientContext(api.input)
    await started.promise
    abort.abort()
    expect((await result).state.status).toBe("available")
    expect(timeout.mock.calls).toEqual([[3_000], [3_000]])
    expect(calls).toBe(2)
  } finally {
    timeout.mockRestore()
  }
})

test("retries transient Cloud results once and does not retain a prior allow", async () => {
  let calls = 0
  using api = serve(() => {
    calls++
    if (calls === 1 || calls === 5) return Response.json({ ...profile, clientContext: { status: "unavailable" } })
    if (calls === 3 || calls === 4) return new Response(null, { status: calls === 3 ? 503 : 429 })
    return Response.json({ ...profile, clientContext: available })
  })
  expect((await resolveClientContext(api.input)).state.status).toBe("available")
  expect(calls).toBe(2)
  const denied = await resolveClientContext({ ...api.input, refresh: true })
  expect(denied.state).toMatchObject({ status: "unavailable", reason: "context_unavailable" })
  expect(calls).toBe(4)
  expect((await resolveClientContext(api.input)).state.status).toBe("available")
  expect(calls).toBe(6)
})

test("caches a stable immutable success for 30 seconds and expires at the boundary", async () => {
  let now = 10_000
  let calls = 0
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  try {
    using api = serve(() => {
      calls++
      return calls === 1
        ? Response.json({ ...profile, organizations: [organization], clientContext: available })
        : new Response(null, { status: 403 })
    })
    const result = await resolveClientContext(api.input)
    expect(result.expiresAt).toBe(40_000)
    expect(Object.isFrozen(result.state)).toBe(true)
    expect(Object.isFrozen(result.profile?.organizations?.at(0))).toBe(true)
    now = 39_999
    expect(await resolveClientContext(api.input)).toBe(result)
    expect(calls).toBe(1)
    now = 40_000
    expect((await resolveClientContext(api.input)).state).toMatchObject({ reason: "credential_rejected" })
    expect(calls).toBe(2)
  } finally {
    clock.mockRestore()
  }
})

test("separates origin, bearer and scope and coalesces cached revalidations", async () => {
  let calls = 0
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const response = () => Response.json({ ...profile, clientContext: { ...available, organizations: [] } })
  using api = serve(async () => {
    calls++
    if (calls === 4) {
      started.resolve()
      await release.promise
    }
    return response()
  })
  using other = serve(response, api.input.token)
  const first = await resolveClientContext(api.input)
  expect(await resolveClientContext({ ...api.input, origin: `${api.input.origin}/` })).toBe(first)
  expect(await resolveClientContext(other.input)).not.toBe(first)
  expect(await resolveClientContext({ ...api.input, token: "different-credential" })).not.toBe(first)
  expect(await resolveClientContext({ ...api.input, scope: "org-a" })).not.toBe(first)
  const pending = resolveClientContext({ ...api.input, refresh: true })
  await started.promise
  const joined = resolveClientContext({ ...api.input, refresh: true })
  const latest = resolveClientContext(api.input)
  release.resolve()
  const [next, duplicate, current] = await Promise.all([pending, joined, latest])
  expect(next).not.toBe(first)
  expect(next.state.status).toBe("available")
  expect(next).toBe(duplicate)
  expect(next).toBe(current)
  expect(calls).toBe(4)
})

test("invalidates all origin/scope entries and drops late outcomes without deleting newer flights", async () => {
  const token = randomUUID()
  const signal = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<Response>()
  const current = Promise.withResolvers<Response>()
  const response = () => Response.json({ ...profile, clientContext: { ...available, organizations: [] } })
  const input = { origin: "https://account.example.test", token }
  const fetcher = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response())
    .mockImplementationOnce(
      Object.assign(
        (_url: string | URL | Request, opts?: RequestInit) => {
          if (!opts?.signal) throw new Error("expected abort signal")
          signal.resolve(opts.signal)
          return release.promise
        },
        { preconnect: fetch.preconnect },
      ),
    )
    .mockImplementationOnce(Object.assign(() => current.promise, { preconnect: fetch.preconnect }))
    .mockResolvedValueOnce(response())
    .mockResolvedValueOnce(response())
  try {
    const scoped = { ...input, scope: "org-a" }
    const other = { ...input, origin: "https://other.example.test" }
    const old = await resolveClientContext(scoped)
    const previous = await resolveClientContext(other)
    const pending = resolveClientContext(input)
    const joined = resolveClientContext(input)
    const abort = await signal.promise
    invalidateClientContext(token)
    expect(abort.aborted).toBe(true)
    const recovery = resolveClientContext(input)
    release.resolve(response())
    expect((await pending).state).toMatchObject({ reason: "context_unavailable" })
    expect((await joined).state).toMatchObject({ reason: "context_unavailable" })
    const latest = resolveClientContext(input)
    current.resolve(response())
    expect(await recovery).toBe(await latest)
    expect(await resolveClientContext(scoped)).not.toBe(old)
    expect(await resolveClientContext(other)).not.toBe(previous)
    expect(fetcher).toHaveBeenCalledTimes(6)
  } finally {
    invalidateClientContext(token)
    fetcher.mockRestore()
  }
})

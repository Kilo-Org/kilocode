import { describe, expect, it, spyOn } from "bun:test"
import { createKiloClient, type KiloClient } from "@kilocode/sdk/v2/client"
import * as vscode from "vscode"
import { KiloProvider } from "../../src/KiloProvider"
import { accountScope, claimAccount, withAccountTransition } from "../../src/kilo-provider/account-generation"
import { handleRefreshProfile, handleSetOrganization, type AuthContext } from "../../src/kilo-provider/handlers/auth"
import { KiloConnectionService } from "../../src/services/cli-backend/connection-service"
import type { OrganizationSwitchResultMessage, WebviewMessage } from "../../webview-ui/src/types/messages"
import type { ProfileData } from "../../webview-ui/src/types/messages/profile"

const profile: ProfileData = {
  profile: { email: "user@example.test", organizations: [{ id: "org-1", name: "Org One", role: "admin" }] },
  balance: null,
  kiloPass: null,
  currentOrgId: "org-1",
}

type Reply = { status: number; body: unknown }
type Route = Reply | ((request: Request) => Reply | Promise<Reply>)

const missing: Reply = { status: 404, body: { name: "NotFound" } }

/**
 * A real client over a stubbed transport, so the handler exercises the same
 * request pipeline the extension uses without a running backend. Without a
 * `start` route the CLI predates the two-step switch and answers 404, so the
 * handler falls back to the one-request `set` route.
 */
function ctx(opts: { set?: Route; start?: Route; complete?: Route; cancel?: Route; profile: Route; remote?: boolean }) {
  const messages: unknown[] = []
  const requests: string[] = []
  const refresh: string[] = []
  const opened: string[] = []
  const routes: Record<string, Route | undefined> = {
    "POST /kilo/organization": opts.set,
    "POST /kilo/organization/start": opts.start ?? missing,
    "POST /kilo/organization/complete": opts.complete,
    "DELETE /kilo/organization": opts.cancel ?? { status: 200, body: true },
  }
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    expect(url.searchParams.get("scope")).toBe("policy")
    const name = `${request.method} ${url.pathname}`
    requests.push(name)
    const route = name in routes ? routes[name] : opts.profile
    if (!route) throw new Error(`unexpected ${name}`)
    const reply = typeof route === "function" ? await route(request) : route
    return new Response(JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    })
  }
  const fake: AuthContext = {
    client: createKiloClient({ baseUrl: "http://127.0.0.1:4096", fetch }),
    postMessage: (msg) => messages.push(msg),
    getWorkspaceDirectory: () => "/workspace",
    openExternal: (url) => void opened.push(url),
    isRemote: () => opts.remote === true,
    disposeGlobal: async (publish) => {
      expect(publish?.()).toBe(false)
      refresh.push("config")
    },
    invalidateProviderUsage: () => refresh.push("provider usage"),
    invalidateProviders: () => refresh.push("provider cache"),
    fetchAndSendProviders: async () => void refresh.push("providers"),
    fetchAndSendAgents: async () => void refresh.push("agents"),
    fetchAndSendSpeechToTextModels: async () => void refresh.push("speech to text"),
  }
  return { fake, messages, requests, refresh, opened }
}

function isSwitchResult(message: unknown): message is OrganizationSwitchResultMessage {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "organizationSwitchResult" &&
    "requestID" in message
  )
}

const results = (messages: unknown[]) => messages.filter(isSwitchResult)

/** Count the profile pushes, so a failed read can be asserted to keep the last-known one. */
function profiles(messages: unknown[]): number {
  return messages.filter(
    (message) => typeof message === "object" && message !== null && "type" in message && message.type === "profileData",
  ).length
}

/** Assert exactly one outcome was posted and return it for field assertions. */
function only(messages: unknown[]): OrganizationSwitchResultMessage {
  const posted = results(messages)
  expect(posted).toHaveLength(1)
  const [result] = posted
  return result
}

describe("handleSetOrganization", () => {
  it("reports success with the profile read after the switch", async () => {
    const { fake, messages, requests } = ctx({
      set: async (request) => {
        expect(await request.json()).toEqual({ organizationId: "org-1" })
        return { status: 200, body: true }
      },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-1", "request-1")

    expect(requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization", "GET /kilo/profile"])
    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-1", ok: true })
    expect("error" in result).toBe(false)
    expect(result.data).toMatchObject({ currentOrgId: "org-1" })
  })

  it("posts one profile push before the result when the read succeeds", async () => {
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-1", "request-6")

    expect(profiles(messages)).toBe(1)
    const index = messages.findIndex(
      (message) =>
        typeof message === "object" && message !== null && "type" in message && message.type === "profileData",
    )
    expect(messages[index]).toMatchObject({ type: "profileData", data: { currentOrgId: "org-1" } })
    expect(messages.findIndex(isSwitchResult)).toBeGreaterThan(index)
    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-6", ok: true })
    expect(result.data).toMatchObject({ currentOrgId: "org-1" })
  })

  it("reports failure when the switch applies but the profile read fails", async () => {
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: { status: 500, body: { message: "profile unavailable" } },
    })
    await handleSetOrganization(fake, "org-1", "request-2")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-2", ok: false, data: null })
    expect(result.error).toBeTruthy()
    expect(profiles(messages)).toBe(0)
  })

  it("reports one failure with no error text when the profile read answers an empty body", async () => {
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: { status: 500, body: {} },
    })
    await handleSetOrganization(fake, "org-1", "request-7")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-7", ok: false, data: null })
    // No backend text, so the webview shows its own localized copy.
    expect("error" in result).toBe(false)
    expect(profiles(messages)).toBe(0)
  })

  it("reports the sentence a rejected switch names in a data.message envelope", async () => {
    const { fake, messages } = ctx({
      set: {
        status: 400,
        body: { name: "BadRequestError", data: { message: "Organization is not available to this account" } },
      },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-9", "request-10")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-10", ok: false })
    expect(result.error).toBe("Organization is not available to this account")
  })

  it("reports the sentence a rejected switch nests under error.message", async () => {
    const { fake, messages } = ctx({
      set: { status: 400, body: { error: { message: "Organization is not available to this account" } } },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-9", "request-8")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-8", ok: false })
    expect(result.error).toBe("Organization is not available to this account")
  })

  it("reports one failure with no error text when the switch is rejected with an empty body", async () => {
    const { fake, messages } = ctx({
      set: { status: 400, body: {} },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-9", "request-9")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-9", ok: false })
    expect("error" in result).toBe(false)
  })

  it("reports the switch error alongside the profile it read afterwards", async () => {
    const { fake, messages } = ctx({
      set: { status: 500, body: { message: "switch rejected" } },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-1", "request-3")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-3", ok: false })
    expect(result.error).toBeTruthy()
    expect(result.data).toMatchObject({ currentOrgId: "org-1" })
  })

  it("reports one failure when both the switch and the profile read fail", async () => {
    const { fake, messages } = ctx({
      set: { status: 500, body: { message: "switch rejected" } },
      profile: { status: 500, body: { message: "profile unavailable" } },
    })
    await handleSetOrganization(fake, null, "request-4")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-4", ok: false, data: null })
    expect(result.error).toBeTruthy()
  })

  it("reports one failure without a client", async () => {
    const messages: unknown[] = []
    const fake: AuthContext = {
      client: null,
      postMessage: (msg) => messages.push(msg),
      getWorkspaceDirectory: () => "/workspace",
      disposeGlobal: async () => {},
      invalidateProviderUsage: () => {},
      invalidateProviders: () => {},
      fetchAndSendProviders: async () => {},
      fetchAndSendAgents: async () => {},
      fetchAndSendSpeechToTextModels: async () => {},
    }
    await handleSetOrganization(fake, "org-1", "request-5")

    const result = only(messages)
    expect(result).toMatchObject({ requestID: "request-5", ok: false, data: null })
    // No backend supplied a message, so the webview shows its own localized copy.
    expect("error" in result).toBe(false)
  })

  it("broadcasts one confirmed policy profile and refreshes existing consumers after a successful write", async () => {
    const selected = { ...profile, policyOrganization: true, accountVersion: "after" }
    const { fake, messages, refresh } = ctx({
      set: { status: 200, body: true },
      profile: { status: 200, body: selected },
    })
    const broadcast: unknown[] = []
    const versions: Array<string | null | undefined> = []
    await handleSetOrganization(
      {
        ...fake,
        broadcastProfile: (msg) => broadcast.push(msg),
        recordCliAccountVersion: (version) => versions.push(version) > 0,
        cliAccountVersion: () => "before",
      },
      "org-1",
      "managed-switch",
    )

    expect(versions).toEqual(["after"])
    expect(broadcast).toEqual([{ type: "profileData", data: selected }])
    expect(messages).toEqual([
      {
        type: "organizationSwitchResult",
        requestID: "managed-switch",
        organizationId: "org-1",
        ok: true,
        data: selected,
      },
    ])
    expect(refresh).toEqual(["provider usage", "provider cache", "config", "providers", "agents", "speech to text"])
  })

  it("holds organizationSwitchResult until post-switch refreshes finish so immediate next switches never race accountScope", async () => {
    const providerRefresh = Promise.withResolvers<void>()
    const providerReached = Promise.withResolvers<void>()
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: { status: 200, body: profile },
    })
    const flow = handleSetOrganization(
      {
        ...fake,
        fetchAndSendProviders: async () => {
          providerReached.resolve()
          await providerRefresh.promise
        },
      },
      "org-1",
      "req-order",
    )
    await providerReached.promise
    // Profile already broadcast, but organizationSwitchResult stays held until refreshes finish.
    expect(profiles(messages)).toBe(1)
    expect(results(messages)).toEqual([])
    providerRefresh.resolve()
    await flow
    expect(only(messages)).toMatchObject({ requestID: "req-order", ok: true })
  })

  it("broadcasts the actual profile but reports failure when it does not confirm the requested selection", async () => {
    const data = { ...profile, policyOrganization: true }
    const { fake, messages } = ctx({ set: { status: 200, body: true }, profile: { status: 200, body: data } })
    await handleSetOrganization(fake, "org-2", "different-org")

    expect(only(messages)).toMatchObject({ requestID: "different-org", ok: false, data })
    expect(messages.at(0)).toEqual({ type: "profileData", data })
  })

  it("retries a transient account_busy conflict and normalizes UUID case when confirming an organization switch", async () => {
    const uuid = "0b6f6a5e-8d0c-4f9a-9b1e-2c3d4e5f6a7b"
    let reads = 0
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: () => {
        reads++
        if (reads === 1) return { status: 409, body: { error: "account_busy" } }
        return {
          status: 200,
          body: {
            ...profile,
            policyOrganization: true,
            currentOrgId: uuid,
            profile: { ...profile.profile, organizations: [{ id: uuid, name: "Anaconda", role: "member" }] },
          },
        }
      },
    })
    await handleSetOrganization(fake, uuid.toUpperCase(), "retry-confirm")

    expect(reads).toBe(2)
    expect(only(messages)).toMatchObject({ requestID: "retry-confirm", ok: true, data: { currentOrgId: uuid } })
  })

  it("does not treat false as a successful write even if the profile names the requested organization", async () => {
    const { fake, messages, refresh } = ctx({
      set: { status: 200, body: false },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-1", "unaccepted")

    expect(only(messages)).toMatchObject({ requestID: "unaccepted", ok: false, data: profile })
    expect(refresh).toEqual([])
  })

  it.each([true, undefined])(
    "uses explicit personal availability to confirm a managed personal selection: %s",
    async (personal) => {
      const data = {
        ...profile,
        currentOrgId: null,
        policyOrganization: true,
        profile: { ...profile.profile, hasPersonalAccount: personal },
      }
      const { fake, messages } = ctx({ set: { status: 200, body: true }, profile: { status: 200, body: data } })
      await handleSetOrganization(fake, null, "unavailable-personal")

      expect(only(messages)).toMatchObject({ requestID: "unavailable-personal", ok: personal === true })
    },
  )

  it.each(["denied", "expired", "account_mismatch"])(
    "reports managed consent failure %s with the prior selection",
    async (reason) => {
      const data = { ...profile, policyOrganization: true }
      const { fake, messages, refresh } = ctx({
        set: { status: 409, body: { error: reason } },
        profile: { status: 200, body: data },
      })
      await handleSetOrganization(fake, "org-2", reason)

      const result = only(messages)
      expect(result).toMatchObject({ requestID: reason, ok: false, data, reason })
      expect("error" in result).toBe(false)
      expect(refresh).toEqual([])
    },
  )

  it("remembers the workspace organization only after a confirmed switch, never after a denial", async () => {
    const remembered: (string | null)[] = []
    const rememberWorkspaceOrganization = async (id: string | null) => void remembered.push(id)
    const confirmed = ctx({ set: { status: 200, body: true }, profile: { status: 200, body: profile } })
    await handleSetOrganization({ ...confirmed.fake, rememberWorkspaceOrganization }, "org-1", "remember")
    const data = { ...profile, currentOrgId: null, policyOrganization: true }
    const denied = ctx({ set: { status: 409, body: { error: "denied" } }, profile: { status: 200, body: data } })
    await handleSetOrganization({ ...denied.fake, rememberWorkspaceOrganization }, "org-1", "deny")

    expect(only(confirmed.messages)).toMatchObject({ ok: true })
    // A denial reverts the selector to the CLI's active organization and asks for nothing again.
    expect(only(denied.messages)).toMatchObject({ ok: false, reason: "denied", data: { currentOrgId: null } })
    expect(denied.requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization", "GET /kilo/profile"])
    expect(remembered).toEqual(["org-1"])
  })

  it("preserves the backend explanation when organization lock policy refuses a switch", async () => {
    const { fake, messages, refresh } = ctx({
      set: {
        status: 409,
        body: { reason: "organization_locked", message: "This VS Code instance is locked to Org One." },
      },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, null, "locked")

    expect(only(messages)).toMatchObject({ ok: false, error: "This VS Code instance is locked to Org One." })
    expect(refresh).toEqual([])
  })

  it("shows an account authorization refusal and preserves the prior organization", async () => {
    const error = "Kilo could not authorize this account for the selected organization."
    const { fake, messages, refresh } = ctx({
      set: { status: 409, body: { reason: "organization_access_blocked", message: error } },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-2", "issuer-refused")

    expect(only(messages)).toMatchObject({ ok: false, error, data: { currentOrgId: "org-1" } })
    expect(only(messages).reason).toBeUndefined()
    expect(refresh).toEqual([])
  })

  it("reads back the unchanged selection when Core cancels consent", async () => {
    const { fake, messages, requests } = ctx({
      set: { status: 409, body: { error: "cancelled" } },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-2", "cancelled-at-consent")

    expect(only(messages)).toMatchObject({
      requestID: "cancelled-at-consent",
      ok: false,
      data: profile,
      cancelled: true,
    })
    expect(requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization", "GET /kilo/profile"])
  })

  it("finishes a switch that needs no consent with the start request alone", async () => {
    const data = { ...profile, policyOrganization: true }
    const { fake, messages, requests, opened, refresh } = ctx({
      start: async (request) => {
        expect(await request.json()).toEqual({ organizationId: "org-1", flow: "auto" })
        return { status: 200, body: { status: "completed" } }
      },
      profile: { status: 200, body: data },
    })
    await handleSetOrganization(fake, "org-1", "silent")

    expect(requests).toEqual(["POST /kilo/organization/start", "GET /kilo/profile"])
    expect(only(messages)).toMatchObject({ requestID: "silent", ok: true, data })
    expect(opened).toEqual([])
    expect(refresh).toEqual(["provider usage", "provider cache", "config", "providers", "agents", "speech to text"])
  })

  it.each([
    ["the prefilled page", "https://kilo.test/device#user_code=BCDF-GHJK"],
    ["the verification page", undefined],
  ])("a remote host approves by device code and opens %s", async (_label, completeUrl) => {
    const data = { ...profile, policyOrganization: true }
    const expiresAt = Date.now() + 60_000
    const { fake, messages, requests, opened } = ctx({
      remote: true,
      start: async (request) => {
        expect(await request.json()).toEqual({ organizationId: "org-1", flow: "device" })
        return {
          status: 200,
          body: {
            status: "pending",
            attemptID: "attempt-1",
            kind: "device",
            url: "https://kilo.test/device",
            ...(completeUrl ? { completeUrl } : {}),
            code: "BCDF-GHJK",
            expiresAt,
          },
        }
      },
      complete: async (request) => {
        expect(await request.json()).toEqual({ attemptID: "attempt-1" })
        return { status: 200, body: true }
      },
      profile: { status: 200, body: data },
    })
    await handleSetOrganization(fake, "org-1", "remote")

    expect(opened).toEqual([completeUrl ?? "https://kilo.test/device"])
    expect(requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization/complete", "GET /kilo/profile"])
    expect(messages[0]).toEqual({
      type: "organizationSwitchChallenge",
      requestID: "remote",
      organizationId: "org-1",
      kind: "device",
      url: "https://kilo.test/device",
      ...(completeUrl ? { completeUrl } : {}),
      code: "BCDF-GHJK",
      expiresAt,
    })
    expect(only(messages)).toMatchObject({ requestID: "remote", ok: true, data })
  })

  it("posts a browser challenge without reopening external URL or showing a device code", async () => {
    const { fake, messages, requests, opened } = ctx({
      start: {
        status: 200,
        body: { status: "pending", attemptID: "attempt-2", kind: "browser", url: "https://kilo.test/authorize" },
      },
      complete: { status: 200, body: true },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-1", "browser")

    expect(opened).toEqual([])
    expect(messages[0]).toEqual({
      type: "organizationSwitchChallenge",
      requestID: "browser",
      organizationId: "org-1",
      kind: "browser",
      url: "https://kilo.test/authorize",
    })
    expect(requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization/complete", "GET /kilo/profile"])
    expect(only(messages)).toMatchObject({ requestID: "browser", ok: true })
  })

  it("cancels the CLI attempt and reads back the selection when a pending switch is cancelled", async () => {
    const cancel = new AbortController()
    const cancelled = Promise.withResolvers<string | null>()
    const { fake, messages, refresh } = ctx({
      start: {
        status: 200,
        body: {
          status: "pending",
          attemptID: "attempt-3",
          kind: "device",
          url: "https://kilo.test/device",
          code: "BCDF-GHJK",
          expiresAt: Date.now() + 60_000,
        },
      },
      complete: (request) => {
        const pending = Promise.withResolvers<Reply>()
        request.signal.addEventListener("abort", () => pending.reject(request.signal.reason), { once: true })
        cancel.abort()
        return pending.promise
      },
      cancel: (request) => {
        cancelled.resolve(new URL(request.url).searchParams.get("attemptID"))
        return { status: 200, body: true }
      },
      profile: { status: 200, body: profile },
    })
    await handleSetOrganization(fake, "org-2", "user-cancel", cancel.signal)

    expect(await cancelled.promise).toBe("attempt-3")
    expect(only(messages)).toMatchObject({ requestID: "user-cancel", ok: false, cancelled: true, data: profile })
    expect(refresh).toEqual([])
  })

  it.each([
    ["start", "browser_unavailable", undefined],
    ["start", "rate_limited", 30],
    ["start", "account_busy", undefined],
    ["complete", "revocation_pending", undefined],
    ["complete", "expired", undefined],
  ] as const)("reports a %s refusal %s as an actionable reason", async (step, reason, retryAfterSeconds) => {
    const refusal = {
      status: 409,
      body: { error: reason, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
    }
    const pending = {
      status: 200,
      body: { status: "pending", attemptID: "attempt-4", kind: "browser", url: "https://kilo.test/authorize" },
    }
    const { fake, messages, refresh } = ctx({
      start: step === "start" ? refusal : pending,
      complete: refusal,
      profile: { status: 200, body: { ...profile, policyOrganization: true } },
    })
    await handleSetOrganization(fake, "org-2", reason)

    const result = only(messages)
    expect(result).toMatchObject({ requestID: reason, ok: false, reason })
    expect(result.retryAfterSeconds).toBe(retryAfterSeconds)
    expect("error" in result).toBe(false)
    expect(refresh).toEqual([])
  })

  it("reconciles a selection that committed before cancellation reached Core", async () => {
    const cancel = new AbortController()
    const data = { ...profile, currentOrgId: "org-2", policyOrganization: true, accountVersion: "committed" }
    const { fake, messages, refresh } = ctx({
      set: async () => {
        cancel.abort()
        throw cancel.signal.reason
      },
      profile: (request) => {
        expect(request.signal.aborted).toBe(false)
        return { status: 200, body: data }
      },
    })
    await handleSetOrganization({ ...fake, cliAccountVersion: () => "prior" }, "org-2", "lost-reply", cancel.signal)
    expect(messages.at(0)).toEqual({ type: "profileData", data })
    expect(only(messages)).toMatchObject({ cancelled: true, ok: false, data })
    expect(refresh).toEqual(["provider usage", "provider cache"])
  })

  it.each(["account", "backend"])("drops a late confirmation from a replaced %s", async (retired) => {
    const reached = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<Reply>()
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: () => {
        reached.resolve()
        return pending.promise
      },
    })
    let active = true
    const flow = handleSetOrganization(
      {
        ...fake,
        accountGeneration: () => 1,
        accountCurrent: () => active || retired !== "account",
        ownsBackend: () => active || retired !== "backend",
      },
      "org-1",
      "retired",
    )
    await reached.promise
    active = false
    pending.resolve({ status: 200, body: profile })
    await flow

    expect(profiles(messages)).toBe(0)
    expect(only(messages)).toMatchObject({ ok: false, data: null, cancelled: true })
  })

  it("drops an ordinary profile response that was read before a policy transition", async () => {
    const reached = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<Reply>()
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: () => {
        reached.resolve()
        return pending.promise
      },
    })
    const refresh = handleRefreshProfile(fake)
    await reached.promise
    await withAccountTransition(async () => {})
    pending.resolve({ status: 200, body: profile })
    await refresh

    expect(messages).toEqual([])
  })

  it("drops a profile response read during consent once the confirmed policy version is published", async () => {
    const reached = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<Reply>()
    const { fake, messages } = ctx({
      set: { status: 200, body: true },
      profile: () => {
        reached.resolve()
        return pending.promise
      },
    })
    let version = "previous"
    await withAccountTransition(async () => {
      const refresh = handleRefreshProfile({ ...fake, cliAccountVersion: () => version })
      await reached.promise
      version = "confirmed"
      pending.resolve({ status: 200, body: profile })
      await refresh
    })

    expect(messages).toEqual([])
  })
})

it("aborts the in-flight SDK request when native organization progress is cancelled", async () => {
  claimAccount()
  const cancel = new AbortController()
  const reached = Promise.withResolvers<Request>()
  const { fake, requests } = ctx({
    set: (request) => {
      const pending = Promise.withResolvers<Reply>()
      request.signal.addEventListener("abort", () => pending.reject(request.signal.reason), { once: true })
      reached.resolve(request)
      return pending.promise
    },
    profile: { status: 200, body: profile },
  })
  const connection = new KiloConnectionService({} as never)
  const state = connection as unknown as { state: string; client: KiloClient | null }
  state.state = "connected"
  state.client = fake.client
  const provider = new KiloProvider({} as never, connection)
  const internal = provider as unknown as { initConnectionPromise: Promise<void>; isWebviewReady: boolean }
  internal.initConnectionPromise = Promise.resolve()
  const receiver = Promise.withResolvers<(message: WebviewMessage) => Promise<void>>()
  const messages: unknown[] = []
  provider.attachToWebview({
    onDidReceiveMessage: (fn: (message: WebviewMessage) => Promise<void>) => {
      receiver.resolve(fn)
      return { dispose: () => {} }
    },
    postMessage: async (message: unknown) => void messages.push(message),
  } as never)
  internal.isWebviewReady = true
  const progress = spyOn(vscode.window, "withProgress").mockImplementation(async (options, task) => {
    expect(options).toMatchObject({ location: vscode.ProgressLocation.Notification, cancellable: true })
    return await task(
      { report: () => {} },
      {
        isCancellationRequested: false,
        onCancellationRequested: (listener) => {
          const abort = () => listener(undefined)
          cancel.signal.addEventListener("abort", abort)
          return { dispose: () => cancel.signal.removeEventListener("abort", abort) }
        },
      },
    )
  })
  try {
    const receive = await receiver.promise
    const flow = receive({ type: "setOrganization", requestID: "native-cancel", organizationId: "org-2" })
    const request = await reached.promise
    expect(accountScope()).toBeUndefined()
    expect(results(messages)).toEqual([])
    await receive({ type: "setOrganization", requestID: "another-change", organizationId: "org-3" })
    expect(only(messages)).toMatchObject({ requestID: "another-change", ok: false, data: null })
    cancel.abort()
    await flow

    expect(progress).toHaveBeenCalledTimes(1)
    expect(request.signal.aborted).toBe(true)
    expect(accountScope()).toBeNumber()
    expect(requests).toEqual(["POST /kilo/organization/start", "POST /kilo/organization", "GET /kilo/profile"])
    expect(results(messages)).toHaveLength(2)
    expect(results(messages).at(-1)).toMatchObject({
      requestID: "native-cancel",
      ok: false,
      data: profile,
      cancelled: true,
    })
    expect(messages.filter((msg) => (msg as { type?: string }).type === "sessionDollarsInvalidated")).toHaveLength(2)
  } finally {
    cancel.abort()
    progress.mockRestore()
    provider.dispose()
    connection.dispose()
  }
})

it("opens the device page and lets the webview cancel its own pending organization switch", async () => {
  claimAccount()
  const completing = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<string | null>()
  const { fake } = ctx({
    start: {
      status: 200,
      body: {
        status: "pending",
        attemptID: "attempt-5",
        kind: "device",
        url: "https://kilo.test/device",
        completeUrl: "https://kilo.test/device#user_code=BCDF-GHJK",
        code: "BCDF-GHJK",
        expiresAt: Date.now() + 60_000,
      },
    },
    complete: (request) => {
      const pending = Promise.withResolvers<Reply>()
      request.signal.addEventListener("abort", () => pending.reject(request.signal.reason), { once: true })
      completing.resolve()
      return pending.promise
    },
    cancel: (request) => {
      cancelled.resolve(new URL(request.url).searchParams.get("attemptID"))
      return { status: 200, body: true }
    },
    profile: { status: 200, body: profile },
  })
  const connection = new KiloConnectionService({} as never)
  const state = connection as unknown as { state: string; client: KiloClient | null }
  state.state = "connected"
  state.client = fake.client
  const provider = new KiloProvider({} as never, connection)
  const internal = provider as unknown as { initConnectionPromise: Promise<void>; isWebviewReady: boolean }
  internal.initConnectionPromise = Promise.resolve()
  const receiver = Promise.withResolvers<(message: WebviewMessage) => Promise<void>>()
  const messages: unknown[] = []
  provider.attachToWebview({
    onDidReceiveMessage: (fn: (message: WebviewMessage) => Promise<void>) => {
      receiver.resolve(fn)
      return { dispose: () => {} }
    },
    postMessage: async (message: unknown) => void messages.push(message),
  } as never)
  internal.isWebviewReady = true
  const opened = spyOn(vscode.env, "openExternal").mockResolvedValue(true)
  const progress = spyOn(vscode.window, "withProgress").mockImplementation(async (_options, task) =>
    task(
      { report: () => {} },
      { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) },
    ),
  )
  try {
    const receive = await receiver.promise
    const flow = receive({ type: "setOrganization", requestID: "inline-cancel", organizationId: "org-2" })
    await completing.promise
    expect(opened).toHaveBeenCalledTimes(1)
    expect(messages).toContainEqual({
      type: "organizationSwitchChallenge",
      requestID: "inline-cancel",
      organizationId: "org-2",
      kind: "device",
      url: "https://kilo.test/device",
      completeUrl: "https://kilo.test/device#user_code=BCDF-GHJK",
      code: "BCDF-GHJK",
      expiresAt: expect.any(Number),
    })
    expect(results(messages)).toEqual([])
    await receive({ type: "cancelOrganizationSwitch", requestID: "inline-cancel" })
    await flow

    expect(await cancelled.promise).toBe("attempt-5")
    expect(only(messages)).toMatchObject({ requestID: "inline-cancel", ok: false, cancelled: true, data: profile })
  } finally {
    opened.mockRestore()
    progress.mockRestore()
    provider.dispose()
    connection.dispose()
  }
})

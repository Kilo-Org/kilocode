/** @jsxImportSource @opentui/solid */ // kilocode_change - new file
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useKeyboard, useRenderer } from "@opentui/solid"
import { beforeEach, expect, test } from "bun:test"
import { onCleanup, onMount, Show } from "solid-js"
import { DialogProvider as ConnectDialog } from "../../src/component/dialog-provider"
import { TuiConfigProvider } from "../../src/config"
import { ArgsProvider } from "../../src/context/args"
import { ClipboardProvider } from "../../src/context/clipboard"
import { ExitProvider } from "../../src/context/exit"
import { KVProvider } from "../../src/context/kv"
import { PermissionProvider } from "../../src/context/permission"
import { ProjectProvider } from "../../src/context/project"
import { SDKProvider } from "../../src/context/sdk"
import { SyncProvider, useSync } from "../../src/context/sync"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { DialogProvider, useDialog } from "../../src/ui/dialog"
import { Toast, ToastProvider } from "../../src/ui/toast"
import { wait } from "../cli/cmd/tui/sync-fixture"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createFetch, directory, eventSource, json } from "../fixture/tui-sdk"

// The managed guards must follow the response, not this process's opt-in: an attached legacy TUI
// can talk to a managed server. Every case runs with the client flag unset.
beforeEach(() => {
  delete process.env.KILO_CLI_TOKEN_ISSUER
  delete process.env.KILO_CLI_MANAGED_ACCOUNT_WIRE
})

for (const outcome of [
  "approved",
  "denied",
  "dismissed",
  "dismissed before challenge",
  "legacy after dismissing the picker",
  "second refusal before the challenge",
  "managed dismissal without the client opt-in",
  "managed refusal without the client opt-in",
  "delayed managed failure after another dialog opened",
  "stale peer refusal after another dialog opened",
  "approved with a failed catalog refresh",
  "approved with a late catalog refresh",
  "approved with organizations",
  "approved organizations while another dialog opened",
  "organization switch dismissed while pending",
  "organization switch pending device challenge approved",
  "organization switch pending device challenge dismissed",
  "reconnect confirmation approved",
  "reconnect confirmation dismissed",
  "reconnect confirmation unknown then committed",
  "approved with unavailable organization context",
  "approved locked to the selected organization",
  "organization switch revocation pending",
  "organization switch unknown outcome",
  "approved with policy profile unavailable",
  "approved with locked organization access blocked",
  "managed sign-in unavailable on this peer",
  "managed callback unavailable on this peer",
  "managed sign-in already signed in",
] as const) {
  test(`Kilo device sign-in: ${outcome}`, async () => {
    await using tmp = await tmpdir()
    await Bun.write(`${tmp.path}/kv.json`, JSON.stringify({ animations_enabled: false }))
    const legacy = outcome === "legacy after dismissing the picker"
    const dismissal =
      outcome === "dismissed before challenge" || outcome === "managed dismissal without the client opt-in"
    const refusal =
      outcome === "second refusal before the challenge" || outcome === "managed refusal without the client opt-in"
    const approved =
      outcome === "approved" ||
      outcome === "approved with a failed catalog refresh" ||
      outcome === "approved with a late catalog refresh"
    const failedRefresh = outcome === "approved with a failed catalog refresh"
    const lateRefresh = outcome === "approved with a late catalog refresh"
    const orgs = outcome === "approved with organizations"
    const gatedProfile = outcome === "approved organizations while another dialog opened"
    const orgDismissed = outcome === "organization switch dismissed while pending"
    const orgChallengeApproved = outcome === "organization switch pending device challenge approved"
    const orgChallengeDismissed = outcome === "organization switch pending device challenge dismissed"
    const orgChallenge = orgChallengeApproved || orgChallengeDismissed
    const orgCompleteGate = Promise.withResolvers<Response>()
    const blockedContext = outcome === "approved with unavailable organization context"
    const lockedOrg = outcome === "approved locked to the selected organization"
    const profileDown = outcome === "approved with policy profile unavailable"
    const accessBlocked = outcome === "approved with locked organization access blocked"
    const pendingCommitted = outcome === "organization switch revocation pending"
    const unknownSwitch = outcome === "organization switch unknown outcome"
    const unknownConfirm = outcome === "reconnect confirmation unknown then committed"
    const confirm =
      outcome === "reconnect confirmation approved" || outcome === "reconnect confirmation dismissed" || unknownConfirm
    const peerRefusedAuthorize = outcome === "managed sign-in unavailable on this peer"
    const peerRefusedCallback = outcome === "managed callback unavailable on this peer"
    const alreadySignedIn = outcome === "managed sign-in already signed in"
    const authorization = Promise.withResolvers<Response>()
    const callback = Promise.withResolvers<Response>()
    const refreshGate = Promise.withResolvers<Response>()
    const profileGate = Promise.withResolvers<Response>()
    const orgGate = Promise.withResolvers<Response>()
    const attemptID = "fixture-attempt"
    const wire: { path: string; method: string; query: string | null; scope: string | null; body: unknown; signal: AbortSignal }[] = []
    const seen = { callbacks: 0, orgSet: false }
    const catalog = { lists: 0, disposed: 0 }
    let exited: unknown
    const calls = createFetch((url) => {
      if (url.pathname === "/provider") {
        catalog.lists++
        // The refresh after sign-in is the second list; the first is the signed-out startup sync.
        if (failedRefresh && catalog.lists > 1)
          return json({ name: "UnknownError", data: { message: "catalog refresh failed" } }, { status: 500 })
        if (lateRefresh && catalog.lists > 1) return refreshGate.promise
        return json({ all: [{ id: "kilo", name: "Kilo Gateway" }], default: {}, connected: [] })
      }
      if (url.pathname === "/provider/auth")
        return json({ kilo: [{ type: "oauth", label: "Kilo Gateway (Device Authorization)" }] })
      if (url.pathname === "/kilo/auth-status") {
        if (unknownSwitch && seen.orgSet)
          return json({ name: "UnknownError", data: { message: "status down" } }, { status: 500 })
        return json({
          authenticated: seen.orgSet,
          legacyAccount: confirm,
          ...(seen.orgSet && pendingCommitted ? { organizationId: "fixture-org" } : {}),
        })
      }
      if (url.pathname === "/instance/dispose") {
        catalog.disposed++
        return json(true)
      }
      return undefined
    })
    async function fetch(input: RequestInfo | URL, init?: RequestInit) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      if (!url.pathname.startsWith("/provider/kilo/oauth") && url.pathname !== "/kilo/profile" && !url.pathname.startsWith("/kilo/organization")) {
        return calls.fetch(request)
      }
      wire.push({
        path: url.pathname,
        method: request.method,
        query: url.searchParams.get("attemptID"),
        scope: url.searchParams.get("scope"),
        body: request.body ? await request.json() : undefined,
        signal: request.signal,
      })
      if (url.pathname.endsWith("/authorize")) {
        // The managed server refuses enrollment from a peer it cannot cancel for.
        if (peerRefusedAuthorize)
          return json({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } }, { status: 400 })
        if (alreadySignedIn) return json({ name: "BadRequest", data: { reason: "already_signed_in" } }, { status: 400 })
        if (wire.filter((item) => item.path.endsWith("/authorize")).length > 1) {
          return json({ name: "BadRequest", data: { reason: "sign_in_in_progress" } }, { status: 400 })
        }
        return authorization.promise
      }
      if (url.pathname.endsWith("/callback")) {
        if (peerRefusedCallback)
          return json({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } }, { status: 400 })
        if (confirm) {
          // The fixture server only holds a grant for confirmation when the client actually
          // asked for a reconnect; an ordinary enrollment completes as `true`.
          seen.callbacks++
          const auth = wire.find((item) => item.path.endsWith("/authorize"))
          const reconnected =
            typeof auth?.body === "object" && auth?.body !== null && "reconnect" in auth.body && auth.body.reconnect === true
          if (!reconnected) return json(true)
          if (unknownConfirm && seen.callbacks > 1)
            return json({
              displayName: "Fixture",
              account: { email: "test@example.invalid", name: "Fixture" },
              confirmationRequired: false,
            })
          return json({
            displayName: "Fixture",
            account: { email: "test@example.invalid", name: "Fixture" },
            confirmationRequired: true,
          })
        }
        return callback.promise
      }
      if (url.pathname.endsWith("/confirm")) {
        if (unknownConfirm)
          return json({ name: "UnknownError", data: { message: "confirm reply lost" } }, { status: 500 })
        return json({
          displayName: "Fixture",
          account: { email: "test@example.invalid", name: "Fixture" },
          confirmationRequired: false,
        })
      }
      if (request.method === "DELETE") return json(true)
      if (url.pathname === "/kilo/organization/complete") {
        const aborted = Promise.withResolvers<Response>()
        const fail = () => aborted.reject(new DOMException("Aborted", "AbortError"))
        if (request.signal.aborted) fail()
        else request.signal.addEventListener("abort", fail, { once: true })
        return Promise.race([orgCompleteGate.promise, aborted.promise])
      }
      if (url.pathname === "/kilo/organization/start" || url.pathname === "/kilo/organization") {
        seen.orgSet = true
        if (pendingCommitted) return json({ error: "revocation_pending" }, { status: 409 })
        if (unknownSwitch) return json({ name: "UnknownError", data: { message: "boom" } }, { status: 500 })
        if (orgChallenge && url.pathname.endsWith("/start")) {
          return json({
            status: "pending",
            attemptID: "org-attempt-1",
            kind: "device",
            url: "https://uts.example.invalid/device",
            completeUrl: "https://uts.example.invalid/device#user_code=BCDF-GHJK",
            code: "BCDF-GHJK",
            expiresAt: Date.now() + 60_000,
          })
        }
        if (!orgDismissed) return json(url.pathname.endsWith("/start") ? { status: "completed" } : true)
        // Like a real fetch under an aborted signal: the request never answers, it rejects,
        // and the SDK surfaces that rejection as an { error } result.
        const aborted = Promise.withResolvers<Response>()
        const fail = () => aborted.reject(new DOMException("Aborted", "AbortError"))
        if (request.signal.aborted) fail()
        else request.signal.addEventListener("abort", fail, { once: true })
        return aborted.promise
      }
      if (url.pathname === "/kilo/profile") {
        if (gatedProfile) return profileGate.promise
        if (blockedContext)
          return json({
            profile: { email: "test@example.invalid", organizations: [], hasPersonalAccount: false },
            currentOrgId: null,
            clientContext: {
              status: "unavailable",
              reason: "context_unavailable",
              message: "Organization context is unavailable right now.",
            },
          })
        if (profileDown)
          return json({ name: "UnknownError", data: { message: "profile down" } }, { status: 500 })
        if (accessBlocked)
          return json({
            profile: {
              email: "test@example.invalid",
              organizations: [{ id: "fixture-org", name: "Fixture Organization", role: "member" }],
              hasPersonalAccount: false,
            },
            currentOrgId: null,
            clientContext: {
              status: "available",
              organizations: [{ id: "fixture-org", managed: true }],
              hasPersonalAccount: false,
              lockedOrganizationId: "fixture-org",
              lockedOrganization: { name: "Fixture Organization", status: "access_blocked" },
            },
          })
        if (lockedOrg)
          return json({
            profile: {
              email: "test@example.invalid",
              organizations: [{ id: "fixture-org", name: "Fixture Organization", role: "member" }],
              hasPersonalAccount: false,
            },
            currentOrgId: "fixture-org",
            clientContext: {
              status: "available",
              organizations: [{ id: "fixture-org", managed: true }],
              hasPersonalAccount: false,
              lockedOrganizationId: "fixture-org",
              lockedOrganization: { name: "Fixture Organization", status: "available" },
            },
          })
        return json({
          profile: {
            email: "test@example.invalid",
            organizations:
              legacy || orgs || orgDismissed || orgChallenge || pendingCommitted || unknownSwitch ? [{ id: "fixture-org", name: "Fixture Organization", role: "member" }] : [],
            hasPersonalAccount: true,
          },
          currentOrgId: null,
        })
      }
      throw new Error(`Unexpected request: ${url.pathname}`)
    }
    fetch.preconnect = globalThis.fetch.preconnect
    const config = createTuiResolvedConfig()

    function OpenDialog() {
      const dialog = useDialog()
      onMount(() => dialog.replace(() => <ConnectDialog />))
      useKeyboard((evt: { name: string; ctrl?: boolean }) => {
        // Replaces the picker while an authorize request is still in flight.
        if (evt.name === "o" && evt.ctrl) dialog.replace(() => <text>Another dialog</text>)
      })
      return <Toast />
    }

    function Ready() {
      const sync = useSync()
      return (
        <Show when={sync.status === "complete"}>
          <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
            <DialogProvider>
              <OpenDialog />
            </DialogProvider>
          </ThemeProvider>
        </Show>
      )
    }

    function Harness() {
      const renderer = useRenderer()
      const keymap = createDefaultOpenTuiKeymap(renderer)
      onCleanup(registerOpencodeKeymap(keymap, renderer, config))
      return (
        <TestTuiContexts paths={{ home: tmp.path, state: tmp.path, worktree: tmp.path }}>
          <ClipboardProvider value={{}}>
            <OpencodeKeymapProvider keymap={keymap}>
              <TuiConfigProvider config={config}>
                <ArgsProvider>
                  <KVProvider>
                    <ToastProvider>
                      <SDKProvider
                        // The legacy server is remote: the client must not gate sign-in on its URL.
                        url={legacy ? "http://192.168.1.10:4096" : "http://127.0.0.1:4096"}
                        directory={directory}
                        fetch={fetch}
                        events={eventSource()}
                      >
                        <PermissionProvider>
                          <ProjectProvider>
                            <ExitProvider
                              exit={(error) => {
                                exited = error
                                throw error
                              }}
                            >
                              <SyncProvider>
                                <Ready />
                              </SyncProvider>
                            </ExitProvider>
                          </ProjectProvider>
                        </PermissionProvider>
                      </SDKProvider>
                    </ToastProvider>
                  </KVProvider>
                </ArgsProvider>
              </TuiConfigProvider>
            </OpencodeKeymapProvider>
          </ClipboardProvider>
        </TestTuiContexts>
      )
    }

    const app = await testRender(() => <Harness />, { width: 100, height: 30 })
    try {
      await wait(() => app.captureCharFrame().includes("Kilo Gateway"))
      app.mockInput.pressEnter()
      if (peerRefusedAuthorize) {
        // The server refused the attempt for this peer; the client surfaces it and starts nothing.
        await wait(() => app.captureCharFrame().includes("Managed Kilo sign-in must"))
        expect(wire).toHaveLength(1)
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (alreadySignedIn) {
        // Picking Kilo Gateway while signed in explains how to switch teams, never the raw wire error.
        await wait(() => app.captureCharFrame().includes("already signed in"))
        expect(app.captureCharFrame()).not.toContain("already_signed_in")
        expect(app.captureCharFrame()).not.toContain("BadRequest")
        expect(app.captureCharFrame()).not.toContain("Connect a provider")
        expect(wire).toHaveLength(1)
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      await wait(() => wire.length === 1)
      expect(wire[0]).toMatchObject({ path: "/provider/kilo/oauth/authorize", method: "POST", body: { method: 0 } })
      if (dismissal || legacy) {
        app.mockInput.pressEscape()
        await wait(() => !app.captureCharFrame().includes("Connect a provider"))
      }
      if (refusal) {
        // A second selection is refused while the first attempt is still starting.
        app.mockInput.pressEnter()
        await wait(() => wire.filter((item) => item.path.endsWith("/authorize")).length === 2)
        expect(wire[1]).toMatchObject({ path: "/provider/kilo/oauth/authorize", method: "POST", body: { method: 0 } })
        await app.flush()
        // The refusal belongs to the second attempt: the first one keeps the picker and its attempt.
        expect(app.captureCharFrame()).toContain("Connect a provider")
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
      }
      if (outcome === "delayed managed failure after another dialog opened") {
        app.mockInput.pressKey("o", { ctrl: true })
        await wait(() => app.captureCharFrame().includes("Another dialog"))
        authorization.resolve(
          json({ name: "BadRequest", data: { reason: "rate_limited", retryAfterSeconds: 30 } }, { status: 429 }),
        )
        await app.flush()
        // The failure belongs to the picker that was replaced, so the newer dialog stays.
        expect(app.captureCharFrame()).toContain("Another dialog")
        expect(app.captureCharFrame()).not.toContain("Connect a provider")
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        return
      }
      if (outcome === "stale peer refusal after another dialog opened") {
        app.mockInput.pressKey("o", { ctrl: true })
        await wait(() => app.captureCharFrame().includes("Another dialog"))
        authorization.resolve(
          json({ name: "BadRequest", data: { reason: "not_available_in_this_mode" } }, { status: 400 }),
        )
        await app.flush()
        // The refusal belongs to the replaced picker: the newer dialog stays, and nothing is cancelled.
        expect(app.captureCharFrame()).toContain("Another dialog")
        expect(app.captureCharFrame()).not.toContain("Connect a provider")
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      authorization.resolve(
        json({
          attemptID: legacy ? undefined : attemptID,
          method: "auto",
          url: "http://test/device",
          instructions: "Sign-in code",
        }),
      )
      if (peerRefusedCallback) {
        // The callback is refused for this peer; the dialog says so and tears the attempt down.
        await wait(
          () =>
            wire.some((item) => item.method === "DELETE") &&
            app.captureCharFrame().includes("Managed Kilo sign-in must"),
        )
        expect(wire.slice(0, 2).map((item) => item.method)).toEqual(["POST", "POST"])
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(1)
        expect(exited).toBeUndefined()
        return
      }
      if (legacy) {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        expect(wire.map((item) => [item.method, item.path])).toEqual([
          ["POST", "/provider/kilo/oauth/authorize"],
          ["POST", "/provider/kilo/oauth/callback"],
          ["GET", "/kilo/profile"],
        ])
        expect(wire[1].body).toEqual({ method: 0 })
        return
      }
      if (refusal) {
        await wait(() => app.captureCharFrame().includes("Waiting for authorization"))
        expect(wire.find((item) => item.path.endsWith("/callback"))).toMatchObject({
          path: "/provider/kilo/oauth/callback",
          method: "POST",
          body: { method: 0, attemptID },
        })
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Signed in to your Kilo personal account"))
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        return
      }
      if (!dismissal && !confirm) {
        await wait(() => wire.length === 2 && app.captureCharFrame().includes("Waiting for authorization"))
        expect(wire[1]).toMatchObject({
          path: "/provider/kilo/oauth/callback",
          method: "POST",
          body: { method: 0, attemptID },
        })
      }
      if (orgs) {
        callback.resolve(json(true))
        // The managed path fetches the policy profile and opens the organization picker.
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        expect(app.captureCharFrame()).not.toContain("Signed in to your Kilo personal account")
        expect(wire.at(-1)).toMatchObject({ path: "/kilo/profile", method: "GET", scope: "policy" })
        app.mockInput.pressEnter()
        await wait(() => wire.some((item) => item.path === "/kilo/organization/start"))
        expect(wire.find((item) => item.path === "/kilo/organization/start")).toMatchObject({
          method: "POST",
          scope: "policy",
          body: { organizationId: "fixture-org", flow: "auto" },
        })
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (gatedProfile) {
        const before = { ...catalog }
        callback.resolve(json(true))
        await wait(() => wire.some((item) => item.path === "/kilo/profile"))
        app.mockInput.pressKey("o", { ctrl: true })
        await wait(() => app.captureCharFrame().includes("Another dialog"))
        profileGate.resolve(
          json({
            profile: {
              email: "test@example.invalid",
              organizations: [{ id: "fixture-org", name: "Fixture Organization", role: "member" }],
              hasPersonalAccount: true,
            },
            currentOrgId: null,
          }),
        )
        // The catalog refresh still finishes in the background, but the late continuation
        // must not replace the dialog the user opened while the profile was loading.
        await wait(() => catalog.lists > before.lists)
        await app.flush()
        expect(app.captureCharFrame()).toContain("Another dialog")
        expect(app.captureCharFrame()).not.toContain("Select Account")
        expect(wire.some((item) => item.path.startsWith("/kilo/organization"))).toBe(false)
        expect(exited).toBeUndefined()
        return
      }
      if (orgChallenge) {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        app.mockInput.pressEnter()
        await wait(() => app.captureCharFrame().includes("BCDF-GHJK"))
        await wait(() => wire.some((item) => item.path === "/kilo/organization/complete"))
        if (orgChallengeDismissed) {
          const before = { ...catalog }
          app.mockInput.pressEscape()
          await wait(() => wire.some((item) => item.method === "DELETE" && item.path === "/kilo/organization"))
          expect(wire.find((item) => item.path === "/kilo/organization/complete")?.signal.aborted).toBe(true)
          expect(wire.find((item) => item.method === "DELETE" && item.path === "/kilo/organization")).toMatchObject({
            query: "org-attempt-1",
            scope: "policy",
          })
          await app.flush()
          expect(catalog.disposed).toBe(before.disposed)
          expect(exited).toBeUndefined()
          return
        }
        const before = { ...catalog }
        orgCompleteGate.resolve(json(true))
        await wait(() => catalog.disposed > before.disposed && catalog.lists > before.lists)
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (orgDismissed) {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        const before = { ...catalog }
        app.mockInput.pressEnter()
        await wait(() => wire.some((item) => item.path === "/kilo/organization/start"))
        const call = wire.find((item) => item.path === "/kilo/organization/start")!
        app.mockInput.pressKey("o", { ctrl: true })
        await wait(() => app.captureCharFrame().includes("Another dialog"))
        expect(call.signal.aborted).toBe(true)
        // The aborted set surfaces as an { error } result; the account state still
        // reconciles in the background, but nothing was proven committed, so no dispose.
        await wait(() => catalog.lists > before.lists)
        await app.flush()
        expect(app.captureCharFrame()).toContain("Another dialog")
        expect(catalog.disposed).toBe(before.disposed)
        expect(exited).toBeUndefined()
        return
      }
      if (pendingCommitted || unknownSwitch) {
        callback.resolve(json(true))
        await wait(() => app.captureCharFrame().includes("Fixture Organization"))
        const before = { ...catalog }
        app.mockInput.pressEnter()
        const expected = pendingCommitted
          ? "previous grant revocation"
          : "Could not confirm"
        await wait(() => app.captureCharFrame().includes(expected))
        expect(app.captureCharFrame()).not.toContain("Failed to set organization")
        expect(app.captureCharFrame()).not.toContain("Switched organization")
        expect(app.captureCharFrame()).not.toContain("Select Account")
        expect(app.captureCharFrame()).toContain("Account state is refreshing")
        await wait(() => catalog.lists > before.lists)
        expect(catalog.disposed).toBe(before.disposed)
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (blockedContext || lockedOrg || profileDown || accessBlocked) {
        callback.resolve(json(true))
        const expected = blockedContext
          ? "Organization context is unavailable right now."
          : lockedOrg
            ? "Signed in to Fixture Organization"
            : profileDown
              ? "Could not load organization profile"
              : "Access to your required organization is blocked"
        await wait(() => app.captureCharFrame().includes(expected))
        expect(app.captureCharFrame()).not.toContain("Signed in to your Kilo personal account")
        expect(app.captureCharFrame()).not.toContain("Select Account")
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (confirm) {
        // Only an explicit reconnect request is held for confirmation by the fixture server.
        expect(wire[0]).toMatchObject({ path: "/provider/kilo/oauth/authorize", body: { method: 0, reconnect: true } })
        await wait(() => app.captureCharFrame().includes("Sign in as test@example.invalid"))
        expect(app.captureCharFrame()).not.toContain("Kilo sign-in failed")
        if (outcome === "reconnect confirmation dismissed") {
          app.mockInput.pressEscape()
          await wait(
            () =>
              wire.some((item) => item.method === "DELETE") &&
              app.captureCharFrame().includes("Kilo sign-in cancelled"),
          )
          expect(wire.some((item) => item.path.endsWith("/confirm"))).toBe(false)
          expect(exited).toBeUndefined()
          return
        }
        app.mockInput.pressEnter()
        await wait(() => app.captureCharFrame().includes("Signed in to your Kilo personal account"))
        expect(wire.find((item) => item.path.endsWith("/confirm"))).toMatchObject({
          method: "POST",
          body: { attemptID },
        })
        expect(wire.filter((item) => item.path.endsWith("/callback"))).toHaveLength(unknownConfirm ? 2 : 1)
        expect(wire.find((item) => item.path === "/kilo/profile")).toMatchObject({ scope: "policy" })
        expect(wire.filter((item) => item.method === "DELETE")).toHaveLength(0)
        expect(exited).toBeUndefined()
        return
      }
      if (approved) {
        const before = { ...catalog }
        callback.resolve(json(true))
        if (failedRefresh) {
          // The failed refresh replaces the transient success toast with the warning, so wait for
          // the durable outcome instead of racing the two toasts.
          await wait(
            () =>
              catalog.lists > before.lists &&
              app.captureCharFrame().includes("model catalog did not refresh"),
          )
        } else {
          await wait(() => app.captureCharFrame().includes("Signed in to your Kilo personal account"))
          // A signed-out TUI cached the signed-out catalog; a successful managed sign-in reloads it.
          await wait(() => catalog.lists > before.lists)
        }
        if (lateRefresh) {
          // The owned dialog closed before the refresh; another dialog opened during the pending
          // refresh must survive it.
          app.mockInput.pressKey("o", { ctrl: true })
          await wait(() => app.captureCharFrame().includes("Another dialog"))
          refreshGate.resolve(json({ all: [], default: {}, connected: [] }))
        }
        await app.flush()
        if (lateRefresh) expect(app.captureCharFrame()).toContain("Another dialog")
        // The dialog never disposes the instance: the callback already does, and a second dispose
        // would start a competing fatal resync.
        expect(catalog.disposed).toBe(before.disposed)
        // A failed refresh must not exit the TUI.
        expect(exited).toBeUndefined()
        expect(wire.map((item) => item.method)).toEqual(["POST", "POST", "GET"])
        expect(wire[2]).toMatchObject({ path: "/kilo/profile", scope: "policy" })
      } else {
        if (outcome === "denied") {
          callback.resolve(
            json({ name: "ProviderAuthOauthCallbackFailed", data: { reason: "denied" } }, { status: 400 }),
          )
          await wait(() => app.captureCharFrame().includes("Kilo sign-in failed."))
        }
        if (outcome === "dismissed") app.mockInput.pressEscape()
        const expected = dismissal ? ["POST", "DELETE"] : ["POST", "POST", "DELETE"]
        await wait(() => wire.length === expected.length)
        expect(wire.map((item) => item.method)).toEqual(expected)
        expect(wire.at(-1)).toMatchObject({ path: "/provider/kilo/oauth", query: attemptID })
        if (outcome === "dismissed") {
          expect(wire[1].signal.aborted).toBe(true)
          callback.resolve(json(true))
        }
      }
      await app.flush()
      expect(app.captureCharFrame()).not.toContain("Waiting for authorization")
      if (!approved) expect(app.captureCharFrame()).not.toContain("Signed in to your Kilo personal account")
    } finally {
      authorization.resolve(json(null))
      callback.resolve(json(false))
      refreshGate.resolve(json({ all: [], default: {}, connected: [] }))
      profileGate.resolve(json({ profile: { email: "test@example.invalid", organizations: [] }, currentOrgId: null }))
      orgGate.resolve(json(true))
      orgCompleteGate.resolve(json(false))
      app.renderer.destroy()
    }
  })
}

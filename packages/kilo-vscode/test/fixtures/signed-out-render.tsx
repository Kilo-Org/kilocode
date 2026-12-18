import assert from "node:assert/strict"
import { Window } from "happy-dom"
import type { ProfileData, ReconnectSettlement } from "../../webview-ui/src/v2/profile"

const window = new Window({ url: "http://localhost" })
Object.defineProperty(window, "origin", { configurable: true, value: "http://localhost" })
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLButtonElement: window.HTMLButtonElement,
  SVGElement: window.SVGElement,
  MutationObserver: window.MutationObserver,
  ResizeObserver: window.ResizeObserver,
  IntersectionObserver: window.IntersectionObserver,
  Event: window.Event,
  MouseEvent: window.MouseEvent,
  MessageEvent: window.MessageEvent,
  customElements: window.customElements,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
})

const posted: unknown[] = []
Object.assign(globalThis, {
  acquireVsCodeApi: () => ({
    postMessage: (msg: unknown) => posted.push(msg),
    getState: () => undefined,
    setState: () => undefined,
  }),
})

const { createSignal } = await import("solid-js")
const { render } = await import("solid-js/web")
const { VSCodeProvider } = await import("../../webview-ui/src/context/vscode")
const { LanguageProvider } = await import("../../webview-ui/src/context/language")
const { DialogProvider } = await import("@kilocode/kilo-ui/context/dialog")
const { ErrorCard } = await import("../../webview-ui/src/v2/assistant")
const { ProfilePanel } = await import("../../webview-ui/src/v2/SettingsApp")
const { createProfile } = await import("../../webview-ui/src/v2/profile")
const { decodeThrottle, oauthFetch, ManagedConnectThrottle } = await import("../../webview-ui/src/v2/oauth")
const { OpenCode } = await import("@opencode/client")
const { default: DeviceAuthCard } = await import("../../webview-ui/src/components/profile/DeviceAuthCard")
const { default: ProfileView } = await import("../../webview-ui/src/components/profile/ProfileView")
const { V2Scope } = await import("../../webview-ui/src/v2/client")
const { post } = await import("../../webview-ui/src/utils/webview-message")

const REJECTED_BODY = JSON.stringify({
  error: { code: "INVALID_TOKEN", message: "Your authentication token is invalid. Please sign in again." },
  error_type: "authentication_required",
})

// 1. ErrorCard: 401 INVALID_TOKEN shows auth-prompt with Sign in button posting openProfile { login: true }.
{
  posted.length = 0
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <ErrorCard
            error={{
              message: "You've been signed out of Kilo.",
              status: 401,
              response: { body: REJECTED_BODY },
            }}
          />
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )

  const prompt = root.querySelector('[data-component="auth-prompt"]')
  assert.ok(prompt, "expected auth-prompt card for 401 INVALID_TOKEN")
  assert.equal(root.querySelector(".error-card"), null)
  assert.ok(prompt.textContent?.includes("Kilo Gateway signed you out"))
  assert.ok(prompt.textContent?.includes("Reconnect Kilo Gateway, then send your message again."))

  const signIn = [...prompt.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Sign in")
  assert.ok(signIn, "expected Sign in button")
  posted.length = 0
  signIn.click()
  assert.deepEqual(posted, [{ type: "openProfile", login: true }])

  dispose()
  root.remove()
}

// 2. ErrorCard: non-401 INVALID_TOKEN and 401 PAID_MODEL_AUTH_REQUIRED render standard error-card.
{
  for (const error of [
    { message: "Bad request", status: 400, response: { body: REJECTED_BODY } },
    {
      message: "You need to sign in to use this model.",
      status: 401,
      response: { body: JSON.stringify({ error: { code: "PAID_MODEL_AUTH_REQUIRED" } }) },
    },
  ]) {
    const root = document.createElement("div")
    document.body.append(root)
    const dispose = render(
      () => (
        <VSCodeProvider>
          <LanguageProvider>
            <ErrorCard error={error} />
          </LanguageProvider>
        </VSCodeProvider>
      ),
      root,
    )
    assert.equal(root.querySelector('[data-component="auth-prompt"]'), null)
    assert.ok(root.querySelector(".error-card"))
    dispose()
    root.remove()
  }
}

// 3. DeviceAuthCard: default countdown fallback is 600s (10:00), not 900s (15:00).
{
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={{ open: () => undefined } as never}>
              <DeviceAuthCard
                status="pending"
                reconnect={false}
                code="ABCD-1234"
                verificationUrl="https://app.kilo.ai/device?code=ABCD-1234"
                onCancel={() => undefined}
                onRetry={() => undefined}
              />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  assert.ok(root.textContent?.includes("10:00"), `expected 10:00 countdown, got: ${root.textContent}`)
  assert.equal(root.textContent?.includes("15:00"), false)
  dispose()
  root.remove()
}

// 3b. DeviceAuthCard: a resumed attempt shows the time left against its absolute deadline, not a fresh interval.
{
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={{ open: () => undefined } as never}>
              <DeviceAuthCard
                status="pending"
                reconnect={false}
                code="ABCD-1234"
                verificationUrl="https://app.kilo.ai/device?code=ABCD-1234"
                expires={Date.now() + 300_000}
                onCancel={() => undefined}
                onRetry={() => undefined}
              />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  assert.ok(root.textContent?.includes("(5:00)"), `expected the remaining 5:00, got: ${root.textContent}`)
  assert.equal(root.textContent?.includes("10:00"), false)
  dispose()
  root.remove()
}

// 4. ProfilePanel: sends profileReady on mount and starts login (showing DeviceAuthCard even if stale profile data exists) when profileLogin arrives.
{
  posted.length = 0
  const [data, setData] = createSignal<ProfileData | null>({
    profile: {
      email: "stale@example.com",
      name: "Stale User",
      organizations: [],
      hasPersonalAccount: true,
      organizationID: null,
    },
    balance: null,
    kiloPass: null,
  })
  const [auth, setAuth] = createSignal<{ status: "idle" } | { status: "initiating"; mode: "login"; flow: number }>({
    status: "idle",
  })
  let logins = 0
  const visibility: boolean[] = []
  let retries = 0
  const fakeProfile = {
    data,
    status: () => undefined,
    auth,
    refresh: () => undefined,
    usage: () => undefined,
    usageLoading: () => false,
    usageError: () => undefined,
    requestUsage: () => undefined,
    refreshUsage: () => undefined,
    offer: () => undefined,
    setVisible: (visible: boolean) => visibility.push(visible),
    cleanupRetrying: () => false,
    retryLegacyCleanup: () => {
      retries++
      setData((current) => current && { ...current, cleanupPending: false })
    },
    login: () => {
      logins++
      setData(null)
      setAuth({ status: "initiating", mode: "login", flow: logins })
    },
    cancel: () => undefined,
    logout: () => undefined,
    setOrganization: () => undefined,
    cancelOrganization: () => undefined,
    orgSwitch: () => ({ kind: "idle" as const }),
    retryOrganization: () => undefined,
    signingOut: () => false,
  }

  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={{ open: () => undefined } as never}>
              <ProfilePanel profile={fakeProfile as never} />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )

  assert.ok(root.textContent?.includes("Stale User"))
  assert.ok(!root.textContent?.includes("old Kilo token"))
  setData((current) => current && { ...current, cleanupPending: true })
  assert.ok(root.textContent?.includes("old Kilo token"))
  const retryButton = Array.from(root.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "Retry",
  )
  assert.ok(retryButton)
  retryButton.click()
  assert.equal(retries, 1)
  assert.ok(!root.textContent?.includes("old Kilo token"))

  assert.deepEqual(
    posted.filter((msg) => (msg as { type?: string }).type === "profileReady"),
    [{ type: "profileReady" }],
  )
  assert.equal(logins, 0)
  assert.ok(root.textContent?.includes("stale@example.com"))

  post({ type: "profileVisibility", visible: true })
  post({ type: "profileVisibility", visible: false })
  post({ type: "profileLogin" })
  await window.happyDOM.waitUntilComplete()

  assert.equal(logins, 1)
  assert.deepEqual(visibility, [true, false])
  assert.equal(auth().status, "initiating")
  assert.equal(root.textContent?.includes("stale@example.com"), false)

  dispose()
  root.remove()
}

// 4b. A shown reconnect status without an offer: the fallback button starts the reconnect preflight, never login.
{
  posted.length = 0
  const [data] = createSignal<ProfileData | null>(null)
  const [auth] = createSignal({ status: "idle" as const })
  let logins = 0
  let reconnects = 0
  const fakeProfile = {
    data,
    status: () => "reconnect" as const,
    auth,
    refresh: () => undefined,
    usage: () => undefined,
    usageLoading: () => false,
    usageError: () => undefined,
    requestUsage: () => undefined,
    refreshUsage: () => undefined,
    offer: () => undefined,
    reconnect: () => {
      reconnects++
    },
    login: () => {
      logins++
    },
    cancel: () => undefined,
    logout: () => undefined,
    setOrganization: () => undefined,
    cancelOrganization: () => undefined,
    orgSwitch: () => ({ kind: "idle" as const }),
    retryOrganization: () => undefined,
    signingOut: () => false,
  }

  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={{ open: () => undefined } as never}>
              <ProfilePanel profile={fakeProfile as never} />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )

  assert.ok(root.textContent?.includes("older token"))
  const reconnect = [...root.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Reconnect to Kilo",
  )
  assert.ok(reconnect, "the shown reconnect status offers its own action")
  reconnect.click()
  assert.equal(reconnects, 1)
  assert.equal(logins, 0, "the reconnect fallback never starts a plain login")

  dispose()
  root.remove()
}

// 5. Bounded managed 429: the interval is clamped and rendered through the localized copy.
{
  // The marker is required; Retry-After is only its fallback and an untyped 429 stays generic.
  assert.equal(decodeThrottle(429, null, JSON.stringify({ error: "rate_limited", retryAfterSeconds: 17 })), 17)
  assert.equal(decodeThrottle(429, "17", JSON.stringify({ error: "rate_limited" })), 17)
  assert.equal(decodeThrottle(429, null, JSON.stringify({ error: "rate_limited" })), 60)
  assert.equal(decodeThrottle(429, "17", JSON.stringify({ error: "other" })), undefined)
  assert.equal(decodeThrottle(400, "17", JSON.stringify({ error: "rate_limited", retryAfterSeconds: 17 })), undefined)
  assert.equal(decodeThrottle(429, "17", ""), undefined)

  // Real generated envelope and declared errors are untouched; only a typed 429 raises the private cause.
  {
    let next = () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            location: { directory: "/d" },
            data: {
              attemptID: "a1",
              url: "https://example.test/device",
              instructions: "Open URL and enter code: ABCD-1234",
              mode: "auto",
              time: { created: 1, expires: 600000 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
    const client = OpenCode.make({ baseUrl: "http://kilo.invalid", fetch: oauthFetch(() => next()) })
    const call = () =>
      client.integration.oauth.connect({ integrationID: "kilo", location: { directory: "/d" }, methodID: "m" })
    const ok = await call()
    assert.equal(ok.data.attemptID, "a1")
    assert.equal(ok.location.directory, "/d")

    next = () =>
      Promise.resolve(
        new Response(JSON.stringify({ message: "bad" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      )
    await assert.rejects(call(), /bad/)

    next = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "rate_limited", retryAfterSeconds: 17 }), {
          status: 429,
          headers: { "retry-after": "17" },
        }),
      )
    const throttled = await call().catch((error) => error)
    assert.equal(throttled.cause instanceof ManagedConnectThrottle, true)
    assert.equal(throttled.cause.seconds, 17)

    next = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "other" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "17" },
        }),
      )
    const generic = await call().catch((error) => error)
    assert.equal(generic instanceof ManagedConnectThrottle, false)
    assert.match(String(generic.message), /UnexpectedStatus: 429/)

    next = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "rate_limited", retryAfterSeconds: 17, padding: "界".repeat(1400) }), {
          status: 429,
          headers: { "retry-after": "17" },
        }),
      )
    await assert.rejects(call(), /UnexpectedStatus: 429/)

    next = () =>
      Promise.resolve(new Response(JSON.stringify({ error: "rate_limited", retryAfterSeconds: 17 }), { status: 429 }))
    await assert.rejects(
      client.integration.oauth.connect({ integrationID: "other", location: { directory: "/d" }, methodID: "m" }),
      /UnexpectedStatus: 429/,
    )
  }

  const [auth, setAuth] = createSignal<
    ReconnectSettlement | { status: "error"; mode: "login"; flow: number; rateLimitedSeconds: number }
  >({ status: "error", mode: "login", flow: 1, rateLimitedSeconds: 42 })
  const fakeProfile = {
    data: () => null,
    status: () => undefined,
    auth,
    refresh: () => undefined,
    usage: () => undefined,
    usageLoading: () => false,
    usageError: () => undefined,
    requestUsage: () => undefined,
    refreshUsage: () => undefined,
    offer: () => undefined,
    cleanupRetrying: () => false,
    retryLegacyCleanup: () => undefined,
    login: () => undefined,
    cancel: () => undefined,
    logout: () => undefined,
    setOrganization: () => undefined,
    cancelOrganization: () => undefined,
    orgSwitch: () => ({ kind: "idle" as const }),
    retryOrganization: () => undefined,
    signingOut: () => false,
  }
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={{ open: () => undefined } as never}>
              <ProfilePanel profile={fakeProfile as never} />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  assert.ok(
    root.textContent?.includes("Too many sign-in attempts. Try again in 42 seconds."),
    `expected bounded 429 copy, got: ${root.textContent}`,
  )
  const labels = () => Array.from(root.querySelectorAll("button"), (button) => button.textContent?.trim())
  const settlement = { status: "settling", mode: "reconnect", flow: 1, attemptID: "con_owned", reason: "stop" } as const
  setAuth({ ...settlement, step: "ready" })
  assert.ok(labels().includes("Check status"))
  assert.ok(!labels().includes("Check if I can retry"))
  setAuth({ ...settlement, step: "cleanup" })
  assert.ok(labels().includes("Check if I can retry"))
  assert.ok(!labels().includes("Check status"))
  dispose()
  root.remove()
}

// 6. Cancel both before and after connect returns; the active device card must offer Retry.
{
  const gate = Promise.withResolvers<{
    data: { attemptID: string; url: string; instructions: string; time: { expires: number } }
  }>()
  let connect = gate.promise
  const polling = Promise.withResolvers<void>()
  const pollResult = Promise.withResolvers<{ data: { status: string } }>()
  const cancels: unknown[] = []
  let polls = 0
  let profile: ReturnType<typeof createProfile> | undefined
  const v2fake = {
    directory: "/d",
    report: () => undefined,
    open: () => undefined,
    api: {
      rpc: () => ({
        authStatus: async () => ({
          authenticated: false,
          organizationID: null,
          server: "",
          uts: { state: "signed_out", version: null },
        }),
        refresh: async () => ({}),
        get: async () => ({}),
      }),
      integration: {
        oauth: {
          connect: () => connect,
          cancel: async (args: unknown) => {
            cancels.push(args)
          },
          status: () => {
            polls++
            polling.resolve()
            return pollResult.promise
          },
        },
      },
      credential: { remove: async () => undefined },
    },
    data: {
      location: {
        integration: {
          sync: async () => undefined,
          list: () => [{ id: "kilo", methods: [{ id: "method-1", type: "oauth" }] }],
        },
      },
      report: () => undefined,
      on: () => () => undefined,
    },
  }
  const Probe = () => {
    const account = createProfile()
    profile = account
    return <ProfileView profile={account} />
  }
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={v2fake as never}>
              <Probe />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  await window.happyDOM.waitUntilComplete()
  assert.ok(profile)
  profile.login()
  await window.happyDOM.waitUntilComplete()
  const initiating = profile.auth()
  assert.equal(initiating.status, "initiating")
  if (initiating.status === "initiating") profile.cancel(initiating.flow)
  gate.resolve({
    data: {
      attemptID: "attempt-late",
      url: "https://example.test/device",
      instructions: "Open URL and enter code: ABCD-1234",
      time: { expires: Date.now() + 600000 },
    },
  })
  await window.happyDOM.waitUntilComplete()

  assert.deepEqual(cancels, [{ integrationID: "kilo", attemptID: "attempt-late", location: { directory: "/d" } }])
  assert.equal(profile.auth().status, "cancelled")
  assert.equal(polls, 0, "a superseded connect must not start polling")

  connect = Promise.resolve({
    data: {
      attemptID: "attempt-active",
      url: "https://example.test/device",
      instructions: "Open URL and enter code: ABCD-1234",
      time: { expires: Date.now() + 600000 },
    },
  })
  profile.login()
  await polling.promise
  assert.equal(profile.auth().status, "pending")
  const button = (label: string) =>
    [...root.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === label)
  const cancel = button("Cancel")
  assert.ok(cancel, "the active device card shows Cancel")
  assert.equal(button("Try Again"), undefined)
  cancel.click()
  assert.equal(profile.auth().status, "cancelled", "cancel must replace the active waiting card")
  assert.ok(root.textContent?.includes("Login cancelled"))
  const retry = button("Try Again")
  assert.ok(retry && !retry.disabled, "the cancelled card offers a retry")
  assert.deepEqual(cancels[1], { integrationID: "kilo", attemptID: "attempt-active", location: { directory: "/d" } })
  pollResult.resolve({ data: { status: "complete" } })
  await Promise.resolve()
  assert.equal(profile.auth().status, "cancelled", "late poll completion cannot reopen the cancelled attempt")
  assert.equal(polls, 1)

  dispose()
  root.remove()
}

{
  let signedIn = false
  const connects: unknown[] = []
  const confirms: unknown[] = []
  const gateway = {
    authStatus: async () => ({
      authenticated: signedIn,
      organizationID: null,
      server: "fixture",
      legacyAccount: true,
      uts: signedIn
        ? { state: "signed_in", displayName: "Guided account", version: "fixture-version" }
        : { state: "signed_out", version: null },
    }),
    profile: async () => ({
      email: "guided@example.test",
      accountVersion: "fixture-version",
      organizationID: null,
      organizations: [],
      hasPersonalAccount: true,
    }),
    balance: async () => ({ balance: 16, accountVersion: "fixture-version" }),
  }
  const scope = {
    directory: "/guided",
    report: (error: unknown) => {
      throw error
    },
    open: () => undefined,
    api: {
      rpc: (def: { id: string }) =>
        def.id === "kilocode.gateway" ? gateway : { get: async () => undefined, refresh: async () => undefined },
      integration: {
        oauth: {
          connect: async (args: unknown) => {
            connects.push(args)
            return {
              data: {
                attemptID: "held-guide",
                url: "https://example.test/device",
                instructions: "",
                time: { expires: Date.now() + 600_000 },
              },
            }
          },
          status: async () => {
            assert.equal(signedIn, false, "the typed confirm already settled the exact attempt")
            return {
              data: {
                status: "confirm",
                confirmation: { displayName: "Guided account", email: "guided@example.test" },
              },
            }
          },
          confirm: async (args: unknown) => {
            confirms.push(args)
            signedIn = true
            return { displayName: "Guided account", confirmationRequired: false }
          },
        },
      },
    },
    data: {
      on: () => () => undefined,
      location: {
        integration: {
          sync: async () => undefined,
          list: () => [{ id: "kilo", methods: [{ id: "device", type: "oauth" }] }],
        },
      },
    },
  }
  const root = document.createElement("div")
  document.body.append(root)
  const dispose = render(
    () => (
      <VSCodeProvider>
        <LanguageProvider>
          <DialogProvider>
            <V2Scope value={scope as never}>
              <ProfilePanel />
            </V2Scope>
          </DialogProvider>
        </LanguageProvider>
      </VSCodeProvider>
    ),
    root,
  )
  const button = (label: string) =>
    [...root.querySelectorAll("button")].find((node) => node.textContent?.trim() === label)
  try {
    await window.happyDOM.waitUntilComplete()
    assert.ok(button("Reconnect Kilo"))
    assert.equal(button("Login with Kilo Code"), undefined)
    button("Reconnect Kilo")?.click()
    await window.happyDOM.waitUntilComplete()
    assert.deepEqual(connects, [
      { integrationID: "kilo", location: { directory: "/guided" }, methodID: "device", reconnect: true },
    ])
    assert.ok(root.textContent?.includes("Reconnect this Kilo account?"))
    assert.ok(root.textContent?.includes("guided@example.test"))
    assert.ok(button("Cancel"))
    assert.ok(button("Confirm reconnect"))
    post({ type: "profileLogin" })
    await window.happyDOM.waitUntilComplete()
    assert.equal(connects.length, 1)
    assert.ok(button("Confirm reconnect"), "sidebar Sign In must not replace the chooser")
    button("Confirm reconnect")?.click()
    await window.happyDOM.waitUntilComplete()
    assert.deepEqual(confirms, [
      { integrationID: "kilo", attemptID: "held-guide", location: { directory: "/guided" }, accept: true },
    ])
    assert.ok(root.textContent?.includes("$16.00"))
    assert.equal(button("Reconnect Kilo"), undefined)
    assert.ok(!root.textContent?.includes("Reconnect this Kilo account?"))
  } finally {
    dispose()
    root.remove()
  }
}

await window.happyDOM.close()

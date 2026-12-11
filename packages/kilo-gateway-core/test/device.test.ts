import { expect, test } from "bun:test"
import { Effect, Fiber } from "effect"
import { KiloDevice } from "../src/index.js"
import { fixture } from "../src/testing.js"

const login = (url: string, preferred?: string | null) =>
  Effect.runPromise(
    KiloDevice.start(url).pipe(Effect.flatMap((code) => KiloDevice.login(url, code, { intervalMs: 1, preferred }))),
  )

test("logs in with the device protocol and selects the backend team", async () => {
  using backend = fixture()
  expect(await login(backend.url)).toEqual({
    token: "fixture-token",
    email: "device@example.test",
    organizationID: "selected",
  })
  expect(backend.requests).toEqual([
    { method: "POST", path: "/api/device-auth/codes", authorization: null },
    { method: "GET", path: "/api/device-auth/codes/ABCD-1234", authorization: null },
    { method: "GET", path: "/api/device-auth/codes/ABCD-1234", authorization: null },
    { method: "GET", path: "/api/profile", authorization: "Bearer fixture-token" },
  ])
})

test("extracts the display user code without falling back to the poll secret", async () => {
  const pollSecret = "WSed8HozsCHf4qWuOTd18rq-yIZ9Mo72yPa9sWJ5hEg"
  using backend = fixture()
  backend.state.code = pollSecret
  backend.state.userCode = "NZYC-4FHF"
  const started = await Effect.runPromise(KiloDevice.start(backend.url))
  expect(started.code).toBe(pollSecret)
  expect(started.user_code).toBe("NZYC-4FHF")
  expect(KiloDevice.userCode(started)).toBe("NZYC-4FHF")
  expect(await Effect.runPromise(KiloDevice.login(backend.url, started, { intervalMs: 1 }))).toEqual({
    token: "fixture-token",
    email: "device@example.test",
    organizationID: "selected",
  })
  expect(backend.requests.filter((item) => item.path === `/api/device-auth/codes/${pollSecret}`)).toHaveLength(2)

  // Falls back to `?code=` in verificationUrl when `user_code` is omitted, null, or blank.
  expect(
    KiloDevice.userCode({
      verificationUrl: "https://app.kilo.ai/device-auth?code=WXYZ-5678",
    }),
  ).toBe("WXYZ-5678")
  expect(
    KiloDevice.userCode({
      user_code: null,
      verificationUrl: "https://app.kilo.ai/device-auth?code=WXYZ-5678",
    }),
  ).toBe("WXYZ-5678")
  expect(
    KiloDevice.userCode({
      user_code: "   ",
      verificationUrl: "https://app.kilo.ai/device-auth?code=WXYZ-5678",
    }),
  ).toBe("WXYZ-5678")

  // Never falls back to the poll secret when neither `user_code` nor `?code=` is present.
  expect(
    KiloDevice.userCode({
      user_code: "   ",
      verificationUrl: "https://app.kilo.ai/device-auth?code=",
    }),
  ).toBeUndefined()

  // Rejects control/escape characters, newlines, duplicate query codes, non-HTTP(S) URLs, and 43-char secrets.
  for (const bad of [
    { user_code: "\x1b[31mABCD-1234", verificationUrl: "https://app.kilo.ai/device-auth?code=ABCD-1234" },
    { user_code: "ABCD-1234\nspoof", verificationUrl: "https://app.kilo.ai/device-auth?code=ABCD-1234" },
    { user_code: pollSecret, verificationUrl: "https://app.kilo.ai/device-auth?code=ABCD-1234" },
    { verificationUrl: "https://app.kilo.ai/device-auth?code=%1b%5b31mABCD-1234" },
    { verificationUrl: "https://app.kilo.ai/device-auth?code=ABCD-1234%0aspoof" },
    { verificationUrl: "https://app.kilo.ai/device-auth?code=ABCD-1234&code=WXYZ-5678" },
    { verificationUrl: `https://app.kilo.ai/device-auth?code=${pollSecret}` },
    { verificationUrl: "javascript:alert(1)?code=ABCD-1234" },
  ]) {
    expect(KiloDevice.userCode(bad)).toBeUndefined()
    expect(KiloDevice.instructions(bad)).toBe("Open the link in your browser to authorize.")
  }


  // Accepts an explicit null `user_code` on the wire and falls back to `?code=` in verificationUrl.
  const nullCodeServer = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({
        code: pollSecret,
        user_code: null,
        verificationUrl: "https://app.kilo.ai/device-auth?code=NULL-1234",
        expiresIn: 60,
      }),
  })
  try {
    const decoded = await Effect.runPromise(KiloDevice.start(nullCodeServer.url.href))
    expect(decoded.user_code).toBeNull()
    expect(KiloDevice.userCode(decoded)).toBe("NULL-1234")
    expect(KiloDevice.instructions(decoded)).toBe("Confirm code matches: NULL-1234")
  } finally {
    nullCodeServer.stop(true)
  }
})



test("keeps a preferred team or Personal that the profile allows, and the backend team otherwise", async () => {
  using backend = fixture()
  expect((await login(backend.url, "first")).organizationID).toBe("first")
  expect((await login(backend.url, null)).organizationID).toBeNull()
  expect((await login(backend.url, "missing")).organizationID).toBe("selected")
  backend.state.profile = {
    organizations: [
      { id: "first", name: "First" },
      { id: "selected", name: "Selected" },
    ],
    selectedOrganizationId: "selected",
    hasPersonalAccount: false,
  }
  expect((await login(backend.url, null)).organizationID).toBe("selected")
  // Without a profile the login stays on the personal account, whatever the preferred team.
  backend.state.profileStatus = 500
  expect((await login(backend.url, "first")).organizationID).toBeNull()
})

test("starts on the personal account when the profile request fails", async () => {
  using backend = fixture()
  backend.state.profileStatus = 500
  expect((await login(backend.url)).organizationID).toBeNull()
})

for (const [status, body, message] of [
  [403, {}, "denied"],
  [410, {}, "expired"],
  [200, { status: "denied" }, "denied"],
  [200, { status: "approved" }, "Invalid Kilo response"],
] as const) {
  test(`poll HTTP ${status} ${JSON.stringify(body)} fails without a profile request`, async () => {
    using backend = fixture()
    backend.state.pollStatus = status
    backend.state.approved = body
    await expect(login(backend.url)).rejects.toThrow(message)
    expect(backend.requests.some((item) => item.path === "/api/profile")).toBe(false)
  })
}

test("reports rate limits and rejects a verification URL that is not HTTP(S)", async () => {
  using backend = fixture()
  backend.state.createStatus = 429
  await expect(login(backend.url)).rejects.toThrow("Too many pending authorization requests")
  backend.state.createStatus = 200
  backend.state.verificationUrl = "javascript:alert(1)"
  await expect(login(backend.url)).rejects.toThrow("Invalid device verification URL")
})

test("retries temporary poll failures until the user approves", async () => {
  using backend = fixture()
  backend.state.pollErrors = [503, 429, 408, 500]
  expect((await login(backend.url)).token).toBe("fixture-token")
  expect(backend.requests.filter((item) => item.path === "/api/device-auth/codes/ABCD-1234")).toHaveLength(6)
})

test("ends at the code expiry when the Gateway keeps failing or never answers", async () => {
  using backend = fixture()
  backend.state.expiresIn = 0.05
  backend.state.pending = Number.MAX_SAFE_INTEGER
  await expect(login(backend.url)).rejects.toThrow("expired")

  backend.state.pollErrors = Array(1000).fill(503)
  await expect(login(backend.url)).rejects.toThrow("expired")

  backend.state.hang = true
  const started = Date.now()
  await expect(login(backend.url)).rejects.toThrow("expired")
  // The request timeout follows the remaining code lifetime, so a hung request cannot outlive the code.
  expect(Date.now() - started).toBeLessThan(1000)
})

test("stops polling when interrupted", async () => {
  using backend = fixture()
  backend.state.pending = Number.MAX_SAFE_INTEGER
  await Effect.runPromise(
    Effect.gen(function* () {
      const code = yield* KiloDevice.start(backend.url)
      const fiber = yield* KiloDevice.login(backend.url, code, { intervalMs: 1 }).pipe(
        Effect.forkScoped({ startImmediately: true }),
      )
      // Wait for real polling instead of a fixed time: a loaded CI runner can poll less often than the interval.
      // The deadline fails fast with the observed count, and the scope then interrupts the polling fiber.
      const deadline = Date.now() + 2_000
      while (backend.requests.length <= 3 && Date.now() < deadline) yield* Effect.sleep(5)
      expect(backend.requests.length).toBeGreaterThan(3)
      yield* Fiber.interrupt(fiber)
      // Let a request sent before the interruption arrive. With a 1 ms interval, a loop that survived the
      // interruption would still add requests below.
      yield* Effect.sleep(50)
      const count = backend.requests.length
      yield* Effect.sleep(50)
      expect(backend.requests).toHaveLength(count)
    }).pipe(Effect.scoped),
  )
})

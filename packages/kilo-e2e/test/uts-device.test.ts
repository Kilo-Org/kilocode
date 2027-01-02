import { afterEach, describe, expect, test } from "bun:test"
import { completeLocalUtsDeviceSignIn, parseForms, UtsDeviceError } from "../src/managed-policy/uts-device"

const USER_CODE = "ABCD-EFGH"
const EMAIL_CODE = "448822"
const COOKIE = "sid=local-session"

type Seen = {
  requests: string[]
  decision?: Record<string, unknown>
  decisionOrigin?: string | null
  emailForm?: Record<string, string>
}

function page(body: string) {
  return new Response(`<!doctype html><html><body>${body}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  })
}

function localUts(options: { gate?: boolean; approvalBinding?: boolean } = {}) {
  const seen: Seen = { requests: [] }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      const method = request.method
      const signedIn = (request.headers.get("cookie") ?? "").includes(COOKIE)
      seen.requests.push(`${method} ${url.pathname}`)
      if (method === "GET" && url.pathname === "/device") {
        if (!signedIn) {
          return new Response(null, { status: 303, headers: { location: "/signin?return_to=%2Fdevice" } })
        }
        return page(
          `<form method="post" action="/device" id="device-code-form">
          <input type="hidden" name="linked_code" value="">
          <input id="user-code" name="user_code" value="">
          <button type="submit">Continue</button></form>`,
        )
      }
      if (method === "POST" && url.pathname === "/device") {
        const form = new URLSearchParams(await request.text())
        if (!signedIn) {
          return new Response(null, { status: 303, headers: { location: "/signin?return_to=%2Fdevice" } })
        }
        if (form.get("user_code") !== USER_CODE) {
          return page(`<p id="device-code-error">That code is unknown or has expired.</p>`)
        }
        return page(
          `<span id="device-user-code" data-user-code="${USER_CODE}" data-code-source="typed" data-approval-session="sess-1" data-device-code-id="dev-1"${
            options.approvalBinding === false ? "" : ' data-approval-binding="bind-1"'
          }>${USER_CODE}</span>`,
        )
      }
      if (method === "GET" && url.pathname === "/signin") {
        return page(
          `<form method="post" action="/signin/email" id="email-form">
          <input id="email-address" name="email" type="email">
          <input type="hidden" id="email-device-code" name="device_code" value="">
          <button type="submit">Continue with email</button></form>`,
        )
      }
      if (method === "POST" && url.pathname === "/signin/email") {
        const form = new URLSearchParams(await request.text())
        seen.emailForm = Object.fromEntries(form.entries())
        if (form.get("cf-turnstile-response") !== "local-action:email-sign-in") {
          return new Response("refused", { status: 400 })
        }
        return page(
          `<form method="post" action="/signin/code" id="code-form">
          <input name="code" inputmode="numeric">
          <button type="submit">Continue</button></form>`,
        )
      }
      if (method === "POST" && url.pathname === "/signin/code") {
        const form = new URLSearchParams(await request.text())
        if (form.get("code") !== EMAIL_CODE) return new Response("bad code", { status: 400 })
        return new Response(null, {
          status: 303,
          headers: { location: "/device", "set-cookie": `${COOKIE}; Path=/; HttpOnly` },
        })
      }
      if (method === "POST" && url.pathname === "/device/decision") {
        seen.decisionOrigin = request.headers.get("origin")
        if (request.headers.get("origin") !== url.origin) {
          return Response.json({ error: "forbidden_origin" }, { status: 403 })
        }
        const body = (await request.json()) as Record<string, unknown>
        seen.decision = body
        if (options.gate === true) return Response.json({ error: "gate_required" }, { status: 403 })
        if (
          !signedIn ||
          body.user_code !== USER_CODE ||
          body.approval_session !== "sess-1" ||
          body.device_code_id !== "dev-1" ||
          body.approval_binding !== "bind-1" ||
          body.source !== "typed" ||
          body.approve !== true
        ) {
          return Response.json({ error: "client_denied" }, { status: 404 })
        }
        return Response.json({ outcome: "approved" })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return { server, seen, issuer: server.url.origin }
}

const servers: Array<ReturnType<typeof Bun.serve>> = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

describe("local UTS device sign-in adapter", () => {
  test("parses UTS form fields used by the sign-in flow", () => {
    const forms = parseForms(
      `<form method="post" action="/device" id="device-code-form"><input name="user_code" value=""><select name="organization"><option value="personal" selected>Personal</option></select><button name="go" value="1">Go</button></form>`,
      new URL("http://localhost:3200/device"),
    )
    expect(forms).toHaveLength(1)
    expect(forms[0]?.action).toBe("http://localhost:3200/device")
    expect(forms[0]?.fields.map((field) => field.name)).toEqual(["user_code", "organization", "go"])
    expect(forms[0]?.fields[1]?.value).toBe("personal")
    expect(forms[0]?.fields[2]?.type).toBe("submit")
    const typed = parseForms(
      `<form method="post" action="/device"><button type="button" name="resend" value="1">Resend</button><button type="reset" name="clear" value="1">Clear</button><button type="submit" name="go" value="1">Go</button></form>`,
      new URL("http://localhost:3200/device"),
    )
    expect(typed[0]?.fields.map((field) => [field.name, field.type])).toEqual([
      ["resend", "button"],
      ["clear", "reset"],
      ["go", "submit"],
    ])
  })

  test("completes device sign-in through email verification and approval", async () => {
    const uts = localUts()
    servers.push(uts.server)
    const result = await completeLocalUtsDeviceSignIn({
      issuer: uts.issuer,
      verificationUrl: `${uts.issuer}/device#user_code=${USER_CODE}`,
      userCode: "",
      email: "tui@example.test",
      getCode: async (email, signal) => {
        expect(email).toBe("tui@example.test")
        expect(signal).toBeInstanceOf(AbortSignal)
        return EMAIL_CODE
      },
    })
    expect(result).toMatchObject({
      approved: true,
      issuer: uts.issuer,
      email: "tui@example.test",
      emailCodes: 1,
    })
    expect(uts.seen.emailForm).toMatchObject({
      email: "tui@example.test",
      "cf-turnstile-response": "local-action:email-sign-in",
      device_code: USER_CODE,
    })
    expect(uts.seen.decisionOrigin).toBe(uts.issuer)
    expect(uts.seen.decision).toMatchObject({
      user_code: USER_CODE,
      source: "typed",
      approval_session: "sess-1",
      device_code_id: "dev-1",
      approval_binding: "bind-1",
      approve: true,
    })
    expect(uts.seen.requests).toEqual([
      "GET /device",
      "GET /signin",
      "POST /signin/email",
      "POST /signin/code",
      "GET /device",
      "POST /device",
      "POST /device/decision",
    ])
  })

  test("fails clearly when UTS requires a passkey step-up", async () => {
    const uts = localUts({ gate: true })
    servers.push(uts.server)
    await expect(
      completeLocalUtsDeviceSignIn({
        issuer: uts.issuer,
        userCode: USER_CODE,
        email: "tui@example.test",
        getCode: async () => EMAIL_CODE,
      }),
    ).rejects.toMatchObject({ outcome: "gate_required" })
  })

  test("fails when the approval page omits the binding proof", async () => {
    const uts = localUts({ approvalBinding: false })
    servers.push(uts.server)
    await expect(
      completeLocalUtsDeviceSignIn({
        issuer: uts.issuer,
        userCode: USER_CODE,
        email: "tui@example.test",
        getCode: async () => EMAIL_CODE,
      }),
    ).rejects.toBeInstanceOf(UtsDeviceError)
  })

  test("serializes checked radios and named submit controls", async () => {
    const received: Record<string, string>[] = []
    const issuer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (request.method === "GET" && url.pathname === "/device") {
          return page(
            `<form method="post" action="/device">
            <input type="radio" name="choice" value="unchecked">
            <input type="radio" name="choice" value="checked" checked>
            <button type="submit" name="cancel" value="1">Cancel</button>
            <button type="submit" name="confirmation" value="yes">Continue</button></form>`,
          )
        }
        if (request.method === "POST" && url.pathname === "/device") {
          received.push(Object.fromEntries(new URLSearchParams(await request.text()).entries()))
          return page(
            `<span id="device-user-code" data-user-code="${USER_CODE}" data-code-source="typed" data-approval-session="sess-1" data-device-code-id="dev-1" data-approval-binding="bind-1">${USER_CODE}</span>`,
          )
        }
        if (request.method === "POST" && url.pathname === "/device/decision") {
          return Response.json({ outcome: "approved" })
        }
        return new Response("not found", { status: 404 })
      },
    })
    servers.push(issuer)
    await completeLocalUtsDeviceSignIn({
      issuer: issuer.url.origin,
      userCode: USER_CODE,
      email: "tui@example.test",
      getCode: async () => EMAIL_CODE,
    })
    expect(received).toEqual([{ choice: "checked", confirmation: "yes" }])
  })

  test("does not submit named non-submit or secondary controls", async () => {
    const received: Record<string, string>[] = []
    const issuer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url)
        if (request.method === "GET" && url.pathname === "/device") {
          return page(
            `<form method="post" action="/device">
            <button type="button" name="resend" value="1">Resend</button>
            <button type="submit" name="cancel" value="1">Cancel</button>
            <input name="user_code">
            <button type="submit">Continue</button></form>`,
          )
        }
        if (request.method === "POST" && url.pathname === "/device") {
          received.push(Object.fromEntries(new URLSearchParams(await request.text()).entries()))
          return page(
            `<span id="device-user-code" data-user-code="${USER_CODE}" data-code-source="typed" data-approval-session="sess-1" data-device-code-id="dev-1" data-approval-binding="bind-1">${USER_CODE}</span>`,
          )
        }
        if (request.method === "POST" && url.pathname === "/device/decision") {
          return Response.json({ outcome: "approved" })
        }
        return new Response("not found", { status: 404 })
      },
    })
    servers.push(issuer)
    await completeLocalUtsDeviceSignIn({
      issuer: issuer.url.origin,
      userCode: USER_CODE,
      email: "tui@example.test",
      getCode: async () => EMAIL_CODE,
    })
    expect(received).toEqual([{ user_code: USER_CODE }])
  })

  test("rejects redirects and form actions that leave the issuer origin", async () => {
    const leaked: string[] = []
    const other = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        leaked.push(request.url)
        return page("<p>other service</p>")
      },
    })
    servers.push(other)
    const redirecting = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(null, {
          status: 303,
          headers: { location: `${other.url.origin}/device`, "set-cookie": `${COOKIE}; Path=/; HttpOnly` },
        })
      },
    })
    servers.push(redirecting)
    await expect(
      completeLocalUtsDeviceSignIn({
        issuer: redirecting.url.origin,
        userCode: USER_CODE,
        email: "tui@example.test",
        getCode: async () => EMAIL_CODE,
      }),
    ).rejects.toThrow(/redirect left the UTS issuer origin/)
    expect(leaked).toEqual([])

    const formServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return page(
          `<form method="post" action="${other.url.origin}/device"><input name="user_code"><input type="hidden" name="linked_code"></form>`,
        )
      },
    })
    servers.push(formServer)
    await expect(
      completeLocalUtsDeviceSignIn({
        issuer: formServer.url.origin,
        userCode: USER_CODE,
        email: "tui@example.test",
        getCode: async () => EMAIL_CODE,
      }),
    ).rejects.toThrow(/Form action left the UTS issuer origin/)
    expect(leaked).toEqual([])
  })

  test("aborts an in-flight sign-in when the signal is cancelled", async () => {
    const issuer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) return resolve()
          request.signal.addEventListener("abort", () => resolve(), { once: true })
        })
        return page("")
      },
    })
    servers.push(issuer)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error("cancelled")), 50)
    try {
      const started = performance.now()
      await expect(
        completeLocalUtsDeviceSignIn({
          issuer: issuer.url.origin,
          userCode: USER_CODE,
          email: "tui@example.test",
          getCode: async () => EMAIL_CODE,
          signal: controller.signal,
        }),
      ).rejects.toThrow()
      expect(performance.now() - started).toBeLessThan(2_000)
    } finally {
      clearTimeout(timer)
    }
  })
})

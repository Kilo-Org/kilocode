import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { replaySession, runSession } from "../../../script/kilocode/managed-policy/pty-driver"

const USER_CODE = "ABCD-EFGH"
const EMAIL_CODE = "448822"
const COOKIE = "sid=local-session"

function utsServer() {
  const state = { approved: false, decision: undefined as Record<string, unknown> | undefined }
  const auth = `Basic ${btoa("kilo:test")}`
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      const signedIn = (request.headers.get("cookie") ?? "").includes(COOKIE)
      const html = (body: string) =>
        new Response(`<!doctype html><html><body>${body}</body></html>`, {
          headers: { "content-type": "text/html" },
        })
      if (url.pathname === "/_approved") return Response.json({ approved: state.approved })
      if (url.pathname === "/_session" && request.method === "POST") {
        if (request.headers.get("authorization") !== auth) return new Response("no", { status: 401 })
        return Response.json({ id: "ses_1" })
      }
      if (url.pathname === "/device" && request.method === "GET") {
        if (!signedIn) return new Response(null, { status: 303, headers: { location: "/signin" } })
        return html(
          `<form method="post" action="/device"><input name="user_code"><input type="hidden" name="linked_code"></form>`,
        )
      }
      if (url.pathname === "/device" && request.method === "POST") {
        const form = new URLSearchParams(await request.text())
        if (form.get("user_code") !== USER_CODE) return html(`<p>invalid code</p>`)
        return html(
          `<span id="device-user-code" data-user-code="${USER_CODE}" data-code-source="typed" data-approval-session="sess-1" data-device-code-id="dev-1" data-approval-binding="bind-1">${USER_CODE}</span>`,
        )
      }
      if (url.pathname === "/signin" && request.method === "GET") {
        return html(`<form method="post" action="/signin/email"><input name="email"><input name="device_code"></form>`)
      }
      if (url.pathname === "/signin/email" && request.method === "POST") {
        return html(`<form method="post" action="/signin/code"><input name="code"></form>`)
      }
      if (url.pathname === "/signin/code" && request.method === "POST") {
        const form = new URLSearchParams(await request.text())
        if (form.get("code") !== EMAIL_CODE) return new Response("bad code", { status: 400 })
        return new Response(null, {
          status: 303,
          headers: { location: "/device", "set-cookie": `${COOKIE}; Path=/; HttpOnly` },
        })
      }
      if (url.pathname === "/device/decision" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>
        state.decision = body
        if (request.headers.get("origin") !== url.origin || body.approve !== true) {
          return Response.json({ error: "client_denied" }, { status: 403 })
        }
        state.approved = true
        return Response.json({ outcome: "approved" })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return { server, state }
}

function daemonScript() {
  return `
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const dir = join(process.env.XDG_STATE_HOME, "kilo")
const file = join(dir, "daemon.json")
const sessions = []
const token = "a2lsbzp0ZXN0"
const cmd = process.argv[2]
async function main() {
  if (cmd === "serve") {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        const url = new URL(request.url)
        if (request.headers.get("authorization") !== "Basic " + token) return new Response("no", { status: 401 })
        if (url.pathname === "/session" && request.method === "GET") return Response.json(sessions)
        if (url.pathname === "/session" && request.method === "POST") {
          sessions.push({ id: "ses_1", title: "probe" })
          return Response.json(sessions.at(-1))
        }
        return new Response("no", { status: 404 })
      },
    })
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        pid: process.pid,
        hostname: "127.0.0.1",
        port: 0,
        url: server.url.origin,
        username: "kilo",
        password: "test",
        token,
        version: "test",
        startedAt: new Date().toISOString(),
        log: "daemon.log",
      }),
    )
    setInterval(() => {}, 1000)
    return
  }
  if (cmd === "start") {
    if (existsSync(file)) {
      const existing = JSON.parse(readFileSync(file, "utf8"))
      console.log(JSON.stringify({ running: true, reused: true, started: false, health: { healthy: true, version: "test" }, state: { pid: existing.pid, url: existing.url } }))
      return
    }
    const child = Bun.spawn([process.execPath, import.meta.path, "serve"], { stdio: ["ignore", "ignore", "ignore"], env: process.env })
    child.unref()
    const deadline = Date.now() + 4000
    while (!existsSync(file) && Date.now() < deadline) await Bun.sleep(20)
    const state = JSON.parse(readFileSync(file, "utf8"))
    console.log(JSON.stringify({ running: true, reused: false, started: true, health: { healthy: true, version: "test" }, state: { pid: state.pid, url: state.url, hostname: "127.0.0.1", port: 0, username: "kilo", version: "test", startedAt: state.startedAt, log: "daemon.log" } }))
    return
  }
  if (cmd === "status") {
    console.log(JSON.stringify({ running: existsSync(file), stale: false, file }))
    return
  }
  if (cmd === "stop") {
    let stopped = false
    if (existsSync(file)) {
      try {
        process.kill(JSON.parse(readFileSync(file, "utf8")).pid, "SIGTERM")
        stopped = true
      } catch {}
      rmSync(file, { force: true })
    }
    console.log(JSON.stringify({ stopped, running: false, stale: false, file }))
  }
}
void main()
`
}

function tuiScript(issuer: string) {
  return `
import { readFileSync } from "node:fs"
import { join } from "node:path"
const token = "a2lsbzp0ZXN0"
const daemon = JSON.parse(readFileSync(join(process.env.XDG_STATE_HOME, "kilo", "daemon.json"), "utf8"))
let input = ""
let view = "home"
let content = "Kilo\\nAsk anything\\nctrl+p commands"
let esc = 0
let probing = false
let turn = false
const draw = () => {
  process.stdout.write("\\x1b[2J\\x1b[H" + content + "\\n> " + input)
}
const set = (next) => {
  content = next
  draw()
}
const home = () => "Ask anything\\nctrl+p commands" + (turn ? "\\npf3 lifecycle probe\\npf3 lifecycle probe" : "")
const poll = async () => {
  for (let i = 0; i < 400; i++) {
    const result = await fetch(${JSON.stringify(issuer)} + "/_approved").then((r) => r.json()).catch(() => ({}))
    if (result.approved) {
      view = "home"
      set("Signed in to your Kilo personal account\\n" + home())
      return
    }
    await Bun.sleep(25)
  }
}
const submit = async () => {
  const command = input
  input = ""
  if (view === "connect" && command === "") {
    view = "waiting"
    set("Open URL and enter code: ${USER_CODE}")
    void poll()
    return
  }
  if (command === "/connect") {
    view = "connect"
    set("Connect a provider\\nKilo Gateway")
    return
  }
  if (command === "/models" || view === "models") {
    if (command === "/models") {
      view = "models"
      set("Select model\\nfake-deterministic")
      return
    }
    if (command === "deterministic") {
      view = "home"
      set(home())
      return
    }
  }
  if (command === "pf3 lifecycle probe") {
    turn = true
    await fetch(daemon.url + "/session", { method: "POST", headers: { authorization: "Basic " + token } }).catch(() => undefined)
    set(home())
    return
  }
  if (command === "__fake__:slow:20:500") {
    view = "slow"
    set("esc interrupt")
    return
  }
  draw()
}
process.stdin.setRawMode(true)
process.stdin.resume()
process.stdin.on("data", (chunk) => {
  const text = chunk.toString("utf8")
  if (text.includes("\\x1b")) {
    if (view === "slow") {
      esc += text.split("\\x1b").length - 1
      if (esc === 1) set("esc again to interrupt")
      if (esc >= 2) {
        esc = 0
        view = "home"
        set("interrupted\\n" + home())
      }
      return
    }
  }
  for (const char of text) {
    if (char === "\\r" || char === "\\n") {
      void submit()
      continue
    }
    input += char
  }
  draw()
})
process.on("SIGINT", () => process.exit(0))
process.on("SIGWINCH", draw)
draw()
setInterval(() => {}, 1000)
`
}

describe("tui.lifecycle harness run", () => {
  test("drives the registered flow with daemon, local UTS sign-in, marks and evidence", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-lifecycle-"))
    const uts = utsServer()
    try {
      const project = join(root, "project")
      mkdirSync(project, { recursive: true })
      writeFileSync(join(project, "daemon"), daemonScript())
      const connection = {
        version: 1 as const,
        instanceId: "iso-1",
        origins: {
          web: "http://localhost:39999",
          aiGateway: "http://localhost:39998",
          uts: uts.server.url.origin,
          eventService: "http://localhost:39997",
          sessionIngest: "http://localhost:39996",
        },
        deviations: ["loopback-endpoints-only"],
      }
      const lifecycle = {
        connection,
        email: "tui@example.test",
        getCode: async () => EMAIL_CODE,
      }
      const result = await runSession({
        binary: process.execPath,
        args: ["-e", tuiScript(uts.server.url.origin)],
        flow: "tui.lifecycle",
        cwd: project,
        timeoutMs: 60_000,
        lifecycle,
      })
      expect(result.recording.flow).toBe("tui.lifecycle")
      expect(result.recording.final.text).toContain("interrupted")
      const evidence = result.lifecycle
      expect(evidence?.fidelity).toBe("boundary-fixture")
      expect(evidence?.daemon).toMatchObject({
        started: true,
        reused: false,
        healthy: true,
        sessionsBefore: 0,
        sessionsAfter: 1,
        attached: true,
        stopped: true,
        runningAfterStop: false,
      })
      expect(evidence?.auth).toMatchObject({
        flow: "local-uts-device",
        completed: true,
        emailCodeSource: "command",
      })
      expect(evidence?.terminal.marks).toEqual([
        "daemon-attached",
        "signed-in",
        "onboarded",
        "model-configured",
        "turn-completed",
        "resized",
        "cancelled",
      ])
      expect(evidence?.terminal.resizeEvents).toBe(1)
      expect(evidence?.artifact.unchanged).toBe(true)
      expect(evidence?.environment.fixtureKeysPresent).toEqual([])
      expect(evidence?.environment.keys).not.toContain("KILO_TEST_HOME")
      expect(uts.state.decision).toMatchObject({ user_code: USER_CODE, approve: true })
      uts.state.approved = false
      uts.state.decision = undefined
      const replay = await replaySession(result.recording, {
        binary: process.execPath,
        args: ["-e", tuiScript(uts.server.url.origin)],
        flow: "tui.lifecycle",
        cwd: project,
        timeoutMs: 60_000,
        lifecycle,
      })
      expect(replay.matched).toBe(true)
      expect(replay.flow).toBe("tui.lifecycle")
      expect(uts.state.decision).toMatchObject({ user_code: USER_CODE, approve: true })
    } finally {
      uts.server.stop(true)
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})

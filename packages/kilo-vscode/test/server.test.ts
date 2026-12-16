import { describe, expect, test } from "bun:test"
import type { ChildProcess } from "node:child_process"
import { OpenCode } from "@opencode/client"
import { KiloHandshakeRpc } from "@opencode/schema/kilocode/handshake"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  command,
  environment,
  indexingEnvironment,
  manager,
  serverPlans,
  settingsEnvironment,
  start,
  stop,
} from "../src/server"

const extension = path.resolve(import.meta.dir, "..")

/**
 * Inside a fake server script: the credential `start()` gives the child through `OPENCODE_PASSWORD`. A fake that
 * accepts it passes the identity probe; one that accepts any credential is refused.
 */
const CREDENTIAL = `
  const authorization = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_PASSWORD).toString("base64")
`

function checkout() {
  const dir = mkdtempSync(path.join(tmpdir(), "kilo-vscode-checkout-"))
  const extension = path.join(dir, "packages", "kilo-vscode")
  mkdirSync(extension, { recursive: true })
  mkdirSync(path.join(dir, "script"), { recursive: true })
  writeFileSync(path.join(dir, "script", "dev-isolated.ts"), "")
  return { dir, extension }
}

describe("command", () => {
  test("uses the repository dev entry with an isolated profile when bin/kilo2 is missing", () => {
    const { dir, extension } = checkout()
    const found = command({ extension, storage: "/storage", env: {} })
    expect(found?.args).toEqual([path.join(dir, "script", "dev-isolated.ts"), "serve", "--port", "0", "--stdio"])
    expect(found?.env).toEqual({ KILO_V2_PROFILE: path.join("/storage", "profile") })
    rmSync(dir, { recursive: true })
  })

  test("keeps an explicit KILO_V2_PROFILE", () => {
    const { dir, extension } = checkout()
    expect(command({ extension, storage: "/storage", env: { KILO_V2_PROFILE: "/p" } })?.env).toEqual({
      KILO_V2_PROFILE: "/p",
    })
    rmSync(dir, { recursive: true })
  })

  test("prefers a bundled bin/kilo2", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kilo-vscode-"))
    await mkdir(path.join(dir, "bin"))
    await Bun.write(path.join(dir, "bin", "kilo2"), "")
    expect(command({ extension: dir, storage: "/storage", env: {}, platform: "darwin" })).toEqual({
      cmd: path.join(dir, "bin", "kilo2"),
      args: ["serve", "--port", "0", "--stdio"],
      env: {},
    })
    await rm(dir, { recursive: true })
  })

  test("finds nothing outside the repository without a binary", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kilo-vscode-"))
    expect(command({ extension: dir, storage: "/storage", env: {} })).toBeUndefined()
    await rm(dir, { recursive: true })
  })
})

describe("serverPlans", () => {
  test("is the profile data plan directory for the isolated dev server", () => {
    const cmd = { cmd: "bun", args: [], env: { KILO_V2_PROFILE: path.join(tmpdir(), "profile") } }
    expect(serverPlans(cmd, {})).toBe(path.join(tmpdir(), "profile", "data", "kilo2", "plans"))
  })

  test("is the Kilo data plan directory for the bundled server", () => {
    expect(serverPlans({ cmd: "kilo2", args: [], env: {} }, { XDG_DATA_HOME: "/d" })).toBe(
      path.join("/d", "kilo2", "plans"),
    )
  })
})

test("environment drops v1-only variables and sets the client", () => {
  const env = environment(
    { KILO_PARENT_PID: "1", KILO_TELEMETRY_LEVEL: "all", PATH: "/bin", KILO_CLI_MANAGED_ACCOUNT_WIRE: "0" },
    { OPENCODE_PASSWORD: "x" },
  )
  expect(env.KILO_PARENT_PID).toBeUndefined()
  expect(env.KILO_TELEMETRY_LEVEL).toBeUndefined()
  expect(env).toMatchObject({
    PATH: "/bin",
    KILO_CLIENT: "vscode",
    KILO_PLATFORM: "vscode",
    OPENCODE_PASSWORD: "x",
    NODE_USE_SYSTEM_CA: "1",
    // The host advertises the managed account wire it understands; an inherited value cannot mask it.
    KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
  })
})

test("environment drops inherited server passwords", () => {
  const env = environment({ OPENCODE_PASSWORD: "a", OPENCODE_SERVER_PASSWORD: "b", KILO_SERVER_PASSWORD: "c" }, {})
  expect(env.OPENCODE_PASSWORD).toBeUndefined()
  expect(env.OPENCODE_SERVER_PASSWORD).toBeUndefined()
  expect(env.KILO_SERVER_PASSWORD).toBeUndefined()
})

describe("indexingEnvironment", () => {
  test("disables indexing when no workspace folder is open", () => {
    expect(indexingEnvironment(undefined)).toEqual({ KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace" })
    expect(indexingEnvironment(0)).toEqual({ KILO_DISABLE_CODEBASE_INDEXING: "vscode-no-workspace" })
  })

  test("leaves indexing on when a workspace folder is open", () => {
    expect(indexingEnvironment(1)).toEqual({})
  })
})

describe("settingsEnvironment", () => {
  const editor = "Visual Studio Code 1.114.0"

  test("Swarm worktrees require an explicit opt-in even if inherited from the shell", () => {
    const settings = { claudeCodeCompat: false, extraCaCerts: "", editor }
    const off = environment({ KILO_SWARM_WORKTREES: "1" }, settingsEnvironment(settings))
    expect(off.KILO_AGENT_MANAGER_HOST).toBe("1")
    expect(off.KILO_SWARM_WORKTREES).toBeUndefined()
    expect(settingsEnvironment({ ...settings, swarmWorktrees: true }).KILO_SWARM_WORKTREES).toBe("1")
  })

  test("reports the editor to the Gateway and disables Claude Code loading by default", () => {
    expect(settingsEnvironment({ claudeCodeCompat: false, extraCaCerts: "", editor })).toEqual({
      KILOCODE_EDITOR_NAME: editor,
      KILO_DISABLE_CLAUDE_CODE: "true",
    })
  })

  test("leaves Claude Code loading on when compatibility is enabled", () => {
    expect(settingsEnvironment({ claudeCodeCompat: true, extraCaCerts: "", editor })).toEqual({
      KILOCODE_EDITOR_NAME: editor,
    })
  })

  test("sets the extra CA certificates path, trimmed", () => {
    expect(settingsEnvironment({ claudeCodeCompat: true, extraCaCerts: "/certs/ca.pem ", editor })).toEqual({
      KILOCODE_EDITOR_NAME: editor,
      NODE_EXTRA_CA_CERTS: "/certs/ca.pem",
    })
  })

  test("ignores a blank CA certificates value", () => {
    expect(settingsEnvironment({ claudeCodeCompat: true, extraCaCerts: "   ", editor })).toEqual({
      KILOCODE_EDITOR_NAME: editor,
    })
  })
})

test("environment drops an inherited owned setting but keeps the rest", () => {
  const env = environment(
    {
      KILO_DISABLE_CLAUDE_CODE: "true",
      OPENCODE_DISABLE_CLAUDE_CODE: "true",
      KILO_DISABLE_CLAUDE_CODE_SKILLS: "true",
      NODE_EXTRA_CA_CERTS: "/old.pem",
    },
    {},
  )
  expect(env.KILO_DISABLE_CLAUDE_CODE).toBeUndefined()
  expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBeUndefined()
  expect(env.KILO_DISABLE_CLAUDE_CODE_SKILLS).toBe("true")
  expect(env.NODE_EXTRA_CA_CERTS).toBe("/old.pem")
})

test("manager keeps a failed start, reports it once and retries after a restart", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-manager-"))
  const errors: string[] = []
  const server = manager({
    command: () => ({ cmd: process.execPath, args: ["-e", "process.exit(3)"], env: {} }),
    cwd: root,
    env: process.env,
    onError: (error) => errors.push(error.message),
  })
  const first = server.get()
  await expect(first).rejects.toThrow("exited during startup")
  // Requests during the retry interval do not start another server.
  expect(server.get()).toBe(first)
  expect(errors).toHaveLength(1)
  await server.stop()
  const second = server.get()
  expect(second).not.toBe(first)
  await expect(second).rejects.toThrow("exited during startup")
  expect(errors).toHaveLength(2)
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

test("manager reports every started and stopped server", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-manager-lifecycle-"))
  const firstStop = Promise.withResolvers<void>()
  const secondStop = Promise.withResolvers<void>()
  const script = `
    const http = require("node:http")
    ${CREDENTIAL}
    const server = http.createServer((request, response) => {
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      if (request.url === "/api/info") {
        response.setHeader("content-type", "application/json")
        return response.end(JSON.stringify({ version: "test", pid: process.pid }))
      }
      response.end("ok")
    })
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
    })
    process.stdin.resume()
    process.stdin.on("end", () => server.close())
  `
  let starts = 0
  let stops = 0
  let started: string | undefined
  const server = manager({
    command: () => ({ cmd: process.execPath, args: ["-e", script], env: {} }),
    cwd: root,
    env: process.env,
    onStart: (value) => {
      starts++
      started = value.url
    },
    onStop: () => {
      stops++
      if (stops === 1) firstStop.resolve()
      if (stops === 2) secondStop.resolve()
    },
  })
  const first = await server.get()
  expect(starts).toBe(1)
  expect(started).toBe(first.url)
  const response = await fetch(first.url, { headers: { authorization: first.authorization } })
  expect(response.status).toBe(200)
  expect(await response.text()).toBe("ok")
  // Let the child exit on EOF, independently of manager.stop(), after the client has read the response.
  first.process.stdin!.end()
  await firstStop.promise
  expect(stops).toBe(1)
  expect(first.process.exitCode).toBe(0)
  const second = await server.get()
  expect(starts).toBe(2)
  expect(second.url).not.toBe(first.url)
  const exited = new Promise<void>((resolve) => second.process.once("exit", () => resolve()))
  await server.stop()
  await secondStop.promise
  await exited
  expect(stops).toBe(2)
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 10_000)

test("manager replaces a server that stops answering its health probes", async () => {
  // Answers `requests` requests (the two identity probes of `start`, then health probes), then never again, like a
  // server whose event loop is blocked.
  const script = (requests: number) => `
    const http = require("node:http")
    ${CREDENTIAL}
    let answered = 0
    const server = http.createServer((request, response) => {
      if (answered >= ${requests}) return
      answered++
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ version: "test", pid: process.pid }))
    })
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
    })
    process.stdin.resume()
    process.stdin.on("end", () => process.exit(0))
  `
  // The first server blocks; its replacement keeps answering.
  const scripts = [script(2)]
  const urls: string[] = []
  const replaced = Promise.withResolvers<void>()
  const unresponsive: number[] = []
  const logs: string[] = []
  const server = manager({
    command: () => ({ cmd: process.execPath, args: ["-e", scripts.shift() ?? script(Number.MAX_SAFE_INTEGER)], env: {} }),
    // Not a directory this test removes: Windows cannot remove the working directory of a process still exiting.
    cwd: tmpdir(),
    env: process.env,
    health: { interval: 20, timeout: 100, failures: 3 },
    log: (text) => logs.push(text),
    onUnresponsive: () => {
      unresponsive.push(urls.length)
      throw new Error("fixture notification failure")
    },
    onStart: (value) => {
      urls.push(value.url)
      if (urls.length === 2) replaced.resolve()
    },
  })
  const first = await server.get()
  const exited = Promise.withResolvers<void>()
  first.process.once("exit", () => exited.resolve())
  await replaced.promise
  const second = await server.get()
  const closed = Promise.withResolvers<void>()
  second.process.once("exit", () => closed.resolve())
  try {
    // A throwing notification is logged and does not stop the replacement.
    expect(unresponsive).toEqual([1])
    expect(logs.some((line) => line.includes("fixture notification failure"))).toBe(true)
    expect(second).not.toBe(first)
    expect(second.url).not.toBe(first.url)
    // The blocked server is stopped, not left running beside its replacement.
    await exited.promise
  } finally {
    await server.stop()
    await closed.promise
  }
}, 15_000)

test("start gives the child only the operator token issuer selector", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-env-selector-"))
  const marker = path.join(root, "child-selector")
  const script = `
    const fs = require("node:fs")
    const http = require("node:http")
    ${CREDENTIAL}
    fs.writeFileSync(${JSON.stringify(marker)}, String(process.env.KILO_CLI_TOKEN_ISSUER))
    const server = http.createServer((request, response) => {
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ version: "test", pid: process.pid }))
    })
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
    })
    process.stdin.resume()
    process.stdin.on("end", () => process.exit(0))
  `
  const exited = Promise.withResolvers<void>()
  let child: ChildProcess | undefined
  try {
    const server = await start({
      command: { cmd: process.execPath, args: ["-e", script], env: {} },
      cwd: root,
      env: { KILO_CLI_TOKEN_ISSUER: "uts" },
    })
    child = server.process
    server.process.once("exit", () => exited.resolve())
    expect(readFileSync(marker, "utf8")).toBe("uts")
  } finally {
    if (child && child.exitCode === null) {
      stop(child)
      await exited.promise
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}, 15_000)

/** A script that serves `content-type` and one JSON body on `/api/info`, for the identity check of `start`. */
const identityScript = (contentType: string, body: string) => `
  const http = require("node:http")
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", ${JSON.stringify(contentType)})
    response.end(${JSON.stringify(body)})
  })
  server.listen(0, "127.0.0.1", () => {
    console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
    // The extension must not use this URL, so quitting after it is printed ends the start.
    setTimeout(() => process.exit(0), 500)
  })
`

test("refuses a printed URL that does not answer as the server it started", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-"))
  const started = start({
    command: {
      cmd: process.execPath,
      args: ["-e", identityScript("text/html", "<html>not the server</html>")],
      env: {},
    },
    cwd: root,
    env: process.env,
  })
  await expect(started).rejects.toThrow("did not answer as the Kilo server")
  await expect(started).rejects.toThrow("/api/info returned 200 (text/html)")
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("refuses a printed URL that is not loopback, without sending the credential", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-host-"))
  const script = `
    console.log(JSON.stringify({ url: "https://kilo.invalid" }))
    setTimeout(() => process.exit(0), 300)
    process.stdin.resume()
  `
  const started = start({
    command: { cmd: process.execPath, args: ["-e", script], env: {} },
    cwd: root,
    env: process.env,
  })
  await expect(started).rejects.toThrow("not a loopback http address")
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("refuses a local server that accepts any credential", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-open-"))
  const started = start({
    command: {
      cmd: process.execPath,
      args: ["-e", identityScript("application/json", JSON.stringify({ version: "someone-else" }))],
      env: {},
    },
    cwd: root,
    env: process.env,
  })
  await expect(started).rejects.toThrow("/api/info accepted a wrong credential")
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("retries a printed URL after a transient verification failure", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-retry-"))
  // The first request of the child this test starts fails; the URL line is the same, so the retry must use it again.
  const script = `
    const http = require("node:http")
    ${CREDENTIAL}
    let first = true
    const server = http.createServer((request, response) => {
      if (first) {
        first = false
        response.writeHead(500, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "Boom" }))
      }
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ version: "test", pid: process.pid }))
    })
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
    })
    process.stdin.resume()
    process.stdin.on("end", () => process.exit(0))
  `
  const server = await start({
    command: { cmd: process.execPath, args: ["-e", script], env: {} },
    cwd: root,
    env: process.env,
  })
  expect(server.url).toStartWith("http://127.0.0.1:")
  const exited = new Promise<void>((resolve) => server.process.once("exit", () => resolve()))
  stop(server.process)
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("never sends the generated credential to a server that fails the probe", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-leak-"))
  const marker = path.join(root, "credential-sent")
  // A page server that records any request carrying the password. The probe must reject it before that header is sent.
  const script = `
    const http = require("node:http")
    const fs = require("node:fs")
    ${CREDENTIAL}
    const server = http.createServer((request, response) => {
      if (request.headers.authorization === authorization) fs.writeFileSync(${JSON.stringify(marker)}, "1")
      response.setHeader("content-type", "text/html")
      response.end("<html>not the server</html>")
    })
    server.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + server.address().port }))
      setTimeout(() => process.exit(0), 500)
    })
  `
  const started = start({
    command: { cmd: process.execPath, args: ["-e", script], env: {} },
    cwd: root,
    env: process.env,
  })
  await expect(started).rejects.toThrow("did not answer as the Kilo server")
  expect(existsSync(marker)).toBe(false)
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("reads the URL line after other JSON and a split line", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-split-"))
  const script = `
    const http = require("node:http")
    ${CREDENTIAL}
    const server = http.createServer((request, response) => {
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ version: "test", pid: process.pid }))
    })
    server.listen(0, "127.0.0.1", () => {
      // A log line in JSON, then the URL split across two writes.
      process.stdout.write('{"level":"info"}\\n{"url":"http://127.0.0.1:')
      setTimeout(() => process.stdout.write(server.address().port + '"}\\n'), 100)
    })
    process.stdin.resume()
    process.stdin.on("end", () => process.exit(0))
  `
  const server = await start({
    command: { cmd: process.execPath, args: ["-e", script], env: {} },
    cwd: root,
    env: process.env,
  })
  expect(server.url).toStartWith("http://127.0.0.1:")
  const exited = new Promise<void>((resolve) => server.process.once("exit", () => resolve()))
  stop(server.process)
  // Windows locks the temp directory while the child still runs there, so wait for it before removing.
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("keeps looking for the server when another process prints a URL line", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-identity-skip-"))
  // The first line names a page server, as a stray log on stdout would; the second names the server that answers.
  const script = `
    const http = require("node:http")
    ${CREDENTIAL}
    const page = http.createServer((request, response) => {
      response.setHeader("content-type", "text/html")
      response.end("<html>not the server</html>")
    })
    const kilo = http.createServer((request, response) => {
      if (request.headers.authorization !== authorization) {
        response.writeHead(401, { "content-type": "application/json" })
        return response.end(JSON.stringify({ _tag: "UnauthorizedError" }))
      }
      response.setHeader("content-type", "application/json")
      response.end(JSON.stringify({ version: "test", pid: process.pid }))
    })
    page.listen(0, "127.0.0.1", () => {
      console.log(JSON.stringify({ url: "http://127.0.0.1:" + page.address().port }))
      kilo.listen(0, "127.0.0.1", () => {
        console.log(JSON.stringify({ url: "http://127.0.0.1:" + kilo.address().port }))
      })
    })
    process.stdin.resume()
    process.stdin.on("end", () => process.exit(0))
  `
  const server = await start({
    command: { cmd: process.execPath, args: ["-e", script], env: {} },
    cwd: root,
    env: process.env,
  })
  const info = await fetch(new URL("/api/info", server.url), { headers: { authorization: server.authorization } })
  expect(info.status).toBe(200)
  expect(info.headers.get("content-type")).toBe("application/json")
  const exited = new Promise<void>((resolve) => server.process.once("exit", () => resolve()))
  stop(server.process)
  // Windows locks the temp directory while the child still runs there, so wait for it before removing.
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test("starts the real v2 server, passes the Kilo handshake and stops when stdin closes", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "kilo-vscode-server-"))
  const found = command({ extension, storage: root, env: {} })
  if (!found) throw new Error("dev entry not found")
  // A stale INIT_CWD must not move the server out of the workspace, and an inherited password must not replace ours.
  const server = await start({
    command: found,
    cwd: path.join(root, "workspace"),
    env: { ...process.env, INIT_CWD: root, OPENCODE_PASSWORD: "inherited" },
  })
  const api = OpenCode.make({ baseUrl: server.url, headers: { authorization: server.authorization } })
  const options = { location: { directory: path.join(root, "workspace") } }
  // The server no longer waits for a Location's plugins in rpc.call, so this test waits for the Location's plugins
  // to register before it calls their RPCs.
  for (const deadline = performance.now() + 10_000; performance.now() < deadline; await Bun.sleep(25)) {
    if ((await api.plugin.list(options)).data.length > 0) break
  }
  const info = await api.rpc(KiloHandshakeRpc.Definition).get({}, options)
  expect(info.product).toBe("kilo")
  // Without a location, the server creates the session in its own working directory.
  const session = await api.session.create({})
  expect(await realpath(session.location.directory)).toBe(await realpath(path.join(root, "workspace")))
  const denied = await fetch(`${server.url}/api/info`)
  expect(denied.status).toBe(401)
  const exited = new Promise((resolve) => server.process.once("exit", resolve))
  stop(server.process)
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}, 90_000)

import { expect, test } from "bun:test"
import { mkdir, realpath, rm } from "node:fs/promises"
import path from "node:path"
import { Shell } from "@opencode-ai/core/shell"
import { Effect, Fiber, Stream } from "effect"
import * as Sse from "effect/unstable/encoding/Sse"
import z from "zod"
import producer from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { cliIt, testModelID, type CliFixture } from "../../lib/cli-process"
import { pollWithTimeout } from "../../lib/effect"
import { testProviderConfig } from "../../lib/test-provider"
import { profilePath, profile } from "../fixture/client-context"

const windows = process.platform === "win32"
const bash = windows ? (Shell.gitbash() ?? "bash") : "/bin/bash"
const powershell = [
  ...new Set(
    [
      process.env.KILO_TEST_PWSH,
      Bun.which(windows ? "pwsh.exe" : "pwsh"),
      windows
        ? (Bun.which("powershell.exe") ??
          path.join(process.env.WINDIR ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"))
        : null,
    ].filter((file): file is string => !!file),
  ),
]
const hosts: Partial<Record<NodeJS.Platform, string>> = { darwin: "macos", linux: "linux", win32: "windows" }
const os = hosts[process.platform] ?? "other"
const organization = producer.enabled_empty.organization_id
const revision = producer.layered.revision
const etag = producer.conditional.etag
const token = "managed-permission-cli-fixture"
const route = `/api/organizations/${organization}/policy/permission`
const bear = `Bearer ${token}`
const timeout = 90_000

type Action = "allow" | "ask" | "deny"
type Layer = {
  unrestricted_mode?: "allow" | "deny"
  shell?: Partial<
    Record<"bash" | "powershell", { fallback: "ask" | "deny"; rules: { pattern: string; action: Action }[] }>
  >
  tools?: Record<string, Action>
}

type Flags = Partial<
  Record<"disable_auto_approve" | "disable_telemetry" | "hide_session_dollar_values" | "disable_client_byok", true>
>

// The base envelope comes from the named policy producer at Cloud merge b5f22944f226443780a767f9222efc38f8fe6124.
const cloud = Effect.fn(function* (layers: Layer[], age = producer.enabled_empty.max_age_seconds, flags?: Flags) {
  const hits: {
    pathname: string
    os: string | null
    authorization: string | null
    conditional: string | null
    status: number
  }[] = []
  const envelope = (layers: Layer[], revision: number, flags: Flags | undefined) => ({
    ...producer.enabled_empty,
    revision,
    max_age_seconds: age,
    policy: {
      ...(layers.length
        ? { agent_permissions: { layers: layers.map((layer) => ({ schema_version: 1, ...layer })) } }
        : {}),
      ...(flags ? { client_configuration: flags } : {}),
    },
  })
  let current: { body: object; etag: string } = { body: envelope(layers, revision, flags), etag }
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const url = new URL(req.url)
          const account = url.pathname + url.search === profilePath
          const pathname = account ? profilePath : url.pathname
          if (req.method !== "GET" || (!account && pathname !== route)) {
            return new Response(null, { status: 404 })
          }
          const authorization = req.headers.get("authorization")
          const conditional = req.headers.get("if-none-match")
          const selected = url.searchParams.get("os")
          const status =
            authorization !== bear
              ? 401
              : pathname === route && (selected !== os || url.searchParams.size !== 1)
                ? 400
                : pathname === route && conditional === current.etag
                  ? 304
                  : 200
          hits.push({ pathname, os: selected, authorization, conditional, status })
          if (status >= 400) return new Response(null, { status })
          if (account) return profile("oauth/permission-cli-member", [{ id: organization, managed: true }])
          const headers = { etag: current.etag }
          if (status === 304) return new Response(null, { status, headers })
          return Response.json(current.body, { headers })
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )
  return {
    url: server.url.origin,
    verify() {
      expect(hits).toContainEqual({
        pathname: profilePath,
        os: null,
        authorization: bear,
        conditional: null,
        status: 200,
      })
      expect(hits).toContainEqual({ pathname: route, os, authorization: bear, conditional: null, status: 200 })
    },
    refresh(layers: Layer[], flags?: Flags) {
      current = { body: envelope(layers, revision + 1, flags), etag: '"changed-policy"' }
    },
    publish(snapshot: typeof current) {
      current = snapshot
    },
    hits,
  }
})

function environment({ home, llm }: CliFixture, url: string, shell: string, rules: Record<string, Action> = {}) {
  return {
    PWD: home,
    KILO_API_URL: url,
    KILO_API_KEY: token,
    KILO_ORG_ID: organization,
    KILOCODE_FEATURE: "cli",
    KILO_CONFIG: "",
    KILO_CONFIG_DIR: "",
    KILO_DB: ":memory:",
    KILO_SERVER_PASSWORD: "",
    KILO_TELEMETRY_LEVEL: "off",
    KILO_NO_DAEMON: "1",
    KILO_TEST_MANAGED_CONFIG_DIR: path.join(home, "device-config"),
    KILO_PERMISSION: JSON.stringify({ bash: { "*": "allow", ...rules }, external_directory: "allow", edit: "allow" }),
    KILO_CONFIG_CONTENT: JSON.stringify({
      ...testProviderConfig(llm.url),
      enabled_providers: ["test"],
      model: testModelID,
      small_model: testModelID,
      shell,
      share: "disabled",
      snapshot: false,
      sandbox: { enabled: false },
      agent: { title: { disable: true } },
    }),
  }
}

function api(base: string, dir: string, password?: string) {
  return (route: string, body?: object) =>
    Effect.tryPromise({
      try: async (signal) => {
        const url = new URL(route, base)
        url.searchParams.set("directory", dir)
        const headers = new Headers()
        if (password) headers.set("authorization", `Basic ${btoa(`kilo:${password}`)}`)
        if (body !== undefined) headers.set("content-type", "application/json")
        const res = await fetch(url, {
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
          ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`CLI HTTP ${route}: ${res.status} ${text}`)
        if (res.status === 204) return undefined
        const data: unknown = JSON.parse(text)
        return data
      },
      catch: (err) => err,
    })
}

function pending(request: ReturnType<typeof api>, id: string) {
  return request("/permission").pipe(
    Effect.map((data) =>
      z
        .array(z.looseObject({ id: z.string(), sessionID: z.string() }))
        .parse(data)
        .find((item) => item.sessionID === id),
    ),
  )
}

const events = Effect.fn(function* (url: string, dir: string) {
  const target = new URL("/event", url)
  target.searchParams.set("directory", dir)
  const res = yield* Effect.tryPromise({
    try: (signal) => fetch(target, { signal }),
    catch: (err) => err,
  })
  const body = res.body
  if (!res.ok || !body) throw new Error(`CLI SSE /event: ${res.status}`)
  const frame = z.object({ type: z.string(), properties: z.record(z.string(), z.unknown()) })
  const items: z.infer<typeof frame>[] = []
  yield* Stream.fromReadableStream({ evaluate: () => body, onError: (err) => err }).pipe(
    Stream.decodeText(),
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.runForEach((event) =>
      Effect.sync(() => {
        const parsed = frame.safeParse(JSON.parse(event.data))
        if (parsed.success) items.push(parsed.data)
      }),
    ),
    Effect.forkScoped,
  )
  yield* pollWithTimeout(
    Effect.sync(() => items.find((event) => event.type === "server.connected")),
    "CLI SSE client did not connect",
  )
  return items
})

function shell(command: string, workdir?: string) {
  return { command, description: "Exercise managed shell permissions", ...(workdir ? { workdir } : {}) }
}

const script = Effect.fn(function* ({ llm }: CliFixture, tool: string, input: object) {
  yield* llm.reset
  yield* llm.tool(tool, input)
  yield* llm.text("Finished the fixture turn.")
})

const prompt = Effect.fn(function* (
  fixture: CliFixture,
  request: ReturnType<typeof api>,
  tool: string,
  input: object,
  session?: string,
) {
  const id =
    session ?? z.object({ id: z.string() }).parse(yield* request("/session", { title: "Managed CLI fixture" })).id
  yield* script(fixture, tool, input)
  const route = `/session/${id}/message`
  const body = { agent: "code", parts: [{ type: "text", text: "Run the scripted operation." }] }
  return {
    id,
    send: request(route, body),
    sendAsync: request(`/session/${id}/prompt_async`, body),
    parts: request(route).pipe(
      Effect.map((data) =>
        z
          .array(z.object({ parts: z.array(z.looseObject({ type: z.string() })) }))
          .parse(data)
          .flatMap((message) => message.parts.filter((part) => part.type === "tool")),
      ),
    ),
  }
})

const run = Effect.fn(function* (fixture: CliFixture, env: Record<string, string>, command: string) {
  yield* script(fixture, "bash", shell(command))
  const result = yield* fixture.opencode.run("Run the scripted operation.", {
    env,
    agent: "code",
    format: "json",
    extraArgs: ["--auto", "--title", "Managed CLI fixture", "--dir", fixture.home],
  })
  const event = fixture.opencode.parseJsonEvents(result.stdout).find((event) => event.type === "tool_use")
  if (!event) throw new Error(`No terminal shell event (exit ${result.exitCode})\n${result.stderr}\n${result.stdout}`)
  return { part: event.part, result }
})

function denied(part: unknown, tool: string, input: object, error = /permission|policy|prevents you from using/i) {
  expect(part, `${tool} ${JSON.stringify(input)}`).toMatchObject({
    tool,
    state: { input, status: "error", error: expect.stringMatching(error) },
  })
}

cliIt.live(
  "applies independent organization, editable, device, external-directory, and tool rules to real Bash operations",
  (fixture) =>
    Effect.gen(function* () {
      const org = yield* cloud([
        {
          shell: {
            bash: {
              fallback: "deny",
              rules: [
                { pattern: "type *", action: "allow" },
                { pattern: "printf *", action: "allow" },
                { pattern: "touch *", action: "allow" },
                { pattern: "touch org-denied.txt", action: "deny" },
              ],
            },
          },
        },
        { unrestricted_mode: "deny", tools: { external_directory: "deny", edit: "deny", task: "deny" } },
      ])
      const home = yield* Effect.promise(() => realpath(fixture.home))
      const dir = path.join(home, "project")
      const outside = path.join(home, "outside")
      yield* Effect.promise(() => Promise.all([mkdir(dir), mkdir(outside)]))
      const env = environment(fixture, org.url, bash, {
        "touch local-denied.txt": "deny",
        "touch device-denied.txt": "allow",
      })
      yield* Effect.promise(() =>
        Bun.write(
          path.join(env.KILO_TEST_MANAGED_CONFIG_DIR, "kilo.json"),
          JSON.stringify({ permission: { bash: { "touch device-denied.txt": "deny" } } }),
        ),
      )
      const password = "fixture-cli-password"
      const server = yield* fixture.opencode.serve({
        env: { ...env, KILO_SERVER_USERNAME: "kilo", KILO_SERVER_PASSWORD: password },
        readyTimeoutMs: 30_000,
      })
      const request = api(server.url, dir, password)
      expect(yield* request("/permission/allow-everything", { enable: true })).toBe(false)
      expect(yield* request("/permission/allow-everything", { enable: false })).toBe(true)
      const task = {
        description: "Run a fixture subtask",
        prompt: "Respond with fixture text.",
        subagent_type: "general",
      }
      const child = yield* prompt(fixture, request, "task", task)
      yield* child.send
      denied((yield* child.parts).at(-1), "task", task, /does not allow task/i)
      const allowed = yield* prompt(fixture, request, "bash", shell("type -t shopt"))
      yield* allowed.send
      expect((yield* allowed.parts).at(-1)).toMatchObject({
        tool: "bash",
        state: { status: "completed", output: expect.stringMatching(/\bbuiltin\b/) },
      })
      const cases = [
        { tool: "bash", input: shell("touch org-denied.txt"), file: path.join(dir, "org-denied.txt") },
        { tool: "bash", input: shell("touch local-denied.txt"), file: path.join(dir, "local-denied.txt") },
        { tool: "bash", input: shell("touch device-denied.txt"), file: path.join(dir, "device-denied.txt") },
        {
          tool: "bash",
          input: shell("touch external-denied.txt", outside),
          file: path.join(outside, "external-denied.txt"),
          error: /does not allow external_directory/i,
        },
        {
          tool: "bash",
          input: shell('touch "$(printf uncertain-denied.txt)"'),
          file: path.join(dir, "uncertain-denied.txt"),
        },
        {
          tool: "write",
          input: { filePath: path.join(dir, "edit-denied.txt"), content: "fixture\n" },
          file: path.join(dir, "edit-denied.txt"),
          error: /does not allow edit/i,
        },
      ]
      for (const item of cases) {
        const attempt = yield* prompt(fixture, request, item.tool, item.input)
        yield* attempt.send
        denied((yield* attempt.parts).at(-1), item.tool, item.input, item.error)
        expect(yield* Effect.promise(() => Bun.file(item.file).exists())).toBe(false)
      }
      org.verify()
    }),
  timeout,
)

if (!powershell.length) test.skip("managed PowerShell subprocess (install PowerShell or set KILO_TEST_PWSH)", () => {})
for (const pwsh of powershell) {
  cliIt.live(
    `runs ${path.basename(pwsh)} on ${os} with an omitted shell layer but denies an explicitly missing PowerShell profile`,
    (fixture) =>
      Effect.gen(function* () {
        const policy: Layer = {
          shell: {
            powershell: {
              fallback: "deny",
              rules: [
                { pattern: "Write-Output *", action: "allow" },
                { pattern: "Set-Content *", action: "allow" },
              ],
            },
          },
        }
        const omitted = yield* cloud([policy, { tools: { edit: "deny" } }])
        const allowed = yield* run(
          fixture,
          environment(fixture, omitted.url, pwsh),
          "Write-Output 'POWERSHELL_EXECUTED'",
        )
        fixture.opencode.expectExit(allowed.result, 0)
        expect(allowed.part).toMatchObject({
          tool: "bash",
          state: { status: "completed", output: expect.stringContaining("POWERSHELL_EXECUTED") },
        })
        omitted.verify()

        const missing = yield* cloud([policy, { shell: { bash: { fallback: "ask", rules: [] } } }])
        const command = "Set-Content -Path powershell-denied.txt -Value fixture"
        const attempt = yield* run(fixture, environment(fixture, missing.url, pwsh), command)
        denied(attempt.part, "bash", { command })
        expect(yield* Effect.promise(() => Bun.file(path.join(fixture.home, "powershell-denied.txt")).exists())).toBe(
          false,
        )
        missing.verify()
      }),
    timeout,
  )
}

cliIt.live(
  "kilo run --auto rejects a live managed ask without executing the command",
  (fixture) =>
    Effect.gen(function* () {
      const org = yield* cloud([{ tools: { bash: "ask" } }])
      const command = "touch headless-denied.txt"
      const attempt = yield* run(fixture, environment(fixture, org.url, bash), command)
      fixture.opencode.expectExit(attempt.result, 1)
      denied(attempt.part, "bash", { command })
      expect(attempt.result.stderr).toContain("managed permission requires interactive approval; auto-rejecting")
      expect(yield* Effect.promise(() => Bun.file(path.join(fixture.home, "headless-denied.txt")).exists())).toBe(false)
      org.verify()
    }),
  timeout,
)

cliIt.live(
  "kilo run --auto --attach refuses a managed ask already pending when the client connects",
  (fixture) =>
    Effect.gen(function* () {
      const org = yield* cloud([], producer.enabled_empty.max_age_seconds, { disable_auto_approve: true })
      const command = "touch recovered-denied.txt"
      const env = environment(fixture, org.url, bash, { [command]: "ask" })
      const server = yield* fixture.opencode.serve({ env, readyTimeoutMs: 30_000 })
      const request = api(server.url, fixture.home)
      const turn = yield* prompt(fixture, request, "bash", shell(command))
      yield* turn.sendAsync
      const ask = yield* pollWithTimeout(pending(request, turn.id), "no approval to recover", "15 seconds")
      expect(ask).toMatchObject({ permission: "bash", managed: { revision }, always: [] })
      const result = yield* fixture.opencode.run("Resume the fixture session.", {
        env: { ...env, KILO_API_URL: "http://127.0.0.1:9", KILO_API_KEY: "", KILO_ORG_ID: "" },
        agent: "code",
        format: "json",
        extraArgs: ["--auto", "--attach", server.url, "--session", turn.id, "--dir", fixture.home],
      })
      fixture.opencode.expectExit(result, 1)
      expect(fixture.opencode.parseJsonEvents(result.stdout)).toContainEqual(
        expect.objectContaining({
          type: "error",
          error: "managed permission requires interactive approval; auto-rejecting",
        }),
      )
      const terminal = z.object({ state: z.object({ status: z.enum(["error", "completed"]) }) })
      const part = yield* pollWithTimeout(
        turn.parts.pipe(Effect.map((parts) => parts.find((part) => terminal.safeParse(part).success))),
        "recovered ask did not resolve",
        "10 seconds",
      )
      expect(yield* pending(request, turn.id)).toBeUndefined()
      denied(part, "bash", { command })
      const messages = z.array(z.object({ info: z.object({ role: z.string() }) }))
      expect(
        messages.parse(yield* request(`/session/${turn.id}/message`)).filter((item) => item.info.role === "user"),
      ).toHaveLength(1)
      expect(yield* Effect.promise(() => Bun.file(path.join(fixture.home, "recovered-denied.txt")).exists())).toBe(
        false,
      )
      org.verify()
    }),
  timeout,
)

cliIt.live(
  "the real server exposes managed state, accepts only interactive once, and rechecks a pending operation after refresh",
  (fixture) =>
    Effect.gen(function* () {
      const org = yield* cloud([{ unrestricted_mode: "deny", shell: { bash: { fallback: "ask", rules: [] } } }], 1)
      const server = yield* fixture.opencode.serve({ env: environment(fixture, org.url, bash), readyTimeoutMs: 30_000 })
      const request = api(server.url, fixture.home)
      const state = request("/permission/policy")
      const active = { status: "active", organization, revision, unrestricted: false }
      expect(yield* state).toEqual(active)

      const file = path.join(fixture.home, "interactive.txt")
      const command = "touch interactive.txt"
      const stream = yield* events(server.url, fixture.home)
      const first = yield* prompt(fixture, request, "bash", shell(command))
      const send = yield* first.send.pipe(Effect.forkScoped)
      const ask = yield* pollWithTimeout(
        pending(request, first.id),
        "managed approval did not become pending",
        "15 seconds",
      )
      const live = yield* pollWithTimeout(
        Effect.sync(() => stream.find((event) => event.type === "permission.asked" && event.properties.id === ask.id)),
        "managed approval was not published to SSE",
      )
      expect(ask).toMatchObject({ permission: "bash", managed: { revision }, always: [] })
      expect(live.properties).toEqual(ask)
      const reply = `/permission/${ask.id}/reply`
      expect(yield* request(reply, { reply: "once" })).toBe(false)
      expect(yield* request(reply, { reply: "always", interactive: true })).toBe(false)
      expect(yield* pending(request, first.id)).toEqual(ask)
      expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(false)

      expect(yield* request(reply, { reply: "once", interactive: true })).toBe(true)
      yield* Fiber.join(send)
      yield* pollWithTimeout(
        Effect.sync(() =>
          stream.find((event) => event.type === "session.idle" && event.properties.sessionID === first.id),
        ),
        "session did not become idle after one-time approval",
      )
      expect(
        stream.flatMap((event) =>
          event.type === "permission.replied" && event.properties.requestID === ask.id ? [event.properties.reply] : [],
        ),
      ).toEqual(["once"])
      expect((yield* first.parts).at(-1)).toMatchObject({ tool: "bash", state: { status: "completed" } })
      expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(true)
      yield* Effect.promise(() => rm(file))

      const second = yield* prompt(fixture, request, "bash", shell(command), first.id)
      const again = yield* second.send.pipe(Effect.forkScoped)
      const stale = yield* pollWithTimeout(
        pending(request, first.id),
        "once unexpectedly authorized a second call",
        "15 seconds",
      )
      expect(stale.id).not.toBe(ask.id)
      expect(stale.managed).toEqual({ revision })
      const prior = org.hits.length
      org.refresh([{ unrestricted_mode: "deny", shell: { bash: { fallback: "deny", rules: [] } } }])
      expect(
        yield* pollWithTimeout(
          state.pipe(
            Effect.map((current) => {
              const parsed = z.object({ revision: z.number() }).safeParse(current)
              return parsed.success && parsed.data.revision === revision + 1 ? current : undefined
            }),
          ),
          "the new managed revision did not become active",
          "10 seconds",
        ),
      ).toEqual({ ...active, revision: revision + 1 })
      expect(yield* request(`/permission/${stale.id}/reply`, { reply: "once", interactive: true })).toBe(true)
      yield* Fiber.join(again)
      denied((yield* second.parts).at(-1), "bash", { command })
      expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(false)
      org.verify()
      expect(org.hits.slice(prior)).toContainEqual({
        pathname: route,
        os,
        authorization: bear,
        conditional: etag,
        status: 200,
      })
    }),
  timeout,
)

cliIt.live(
  "revalidates a staged BYOK clear with the old ETag, then dispatches only after the committed clear",
  (fixture) =>
    Effect.gen(function* () {
      const { before, after } = producer.byok_clear
      const org = yield* cloud([], 1)
      // Replay the audited before/after wire with a short TTL and manual approval enabled in both snapshots.
      const publish = (snapshot: typeof before | typeof after) =>
        org.publish({
          etag: snapshot.etag,
          body: {
            ...snapshot.body,
            max_age_seconds: 1,
            policy: {
              ...snapshot.body.policy,
              client_configuration: { ...snapshot.body.policy.client_configuration, disable_auto_approve: true },
            },
          },
        })
      publish(before)
      const command = "touch byok-cleared.txt"
      const env = environment(fixture, org.url, bash, { [command]: "ask" })
      const server = yield* fixture.opencode.serve({ env, readyTimeoutMs: 30_000 })
      const request = api(server.url, fixture.home)
      const state = request("/permission/policy")
      const kept = { disable_auto_approve: true, disable_telemetry: true, hide_session_dollar_values: true }
      const active = {
        status: "active",
        organization,
        revision: before.body.revision,
        unrestricted: false,
        client_configuration: { ...kept, disable_client_byok: true },
      }
      expect(yield* state).toEqual(active)
      const when = (conditional: string, status: number, since: number) =>
        pollWithTimeout(
          state.pipe(
            Effect.map((body) =>
              org.hits
                .slice(since)
                .some((hit) => hit.pathname === route && hit.conditional === conditional && hit.status === status)
                ? body
                : undefined,
            ),
          ),
          `policy did not respond ${status} to ${conditional}`,
          "10 seconds",
        )
      const deniedTurn = yield* prompt(fixture, request, "bash", shell(command))
      const visibility = request(`/session/${deniedTurn.id}/visibility`)
      const blocked = {
        info: {
          error: {
            data: { message: expect.stringContaining("does not allow locally supplied inference credentials") },
          },
        },
      }
      expect(yield* visibility).toEqual({ status: "restricted" })
      expect(yield* deniedTurn.send).toMatchObject(blocked)

      // An uncommitted edit leaves the old published response and validator in effect.
      expect(yield* when(before.etag, 304, org.hits.length)).toEqual(active)
      expect(yield* deniedTurn.send).toMatchObject(blocked)
      expect(yield* fixture.llm.hits).toHaveLength(0)

      publish(after)
      const committed = { ...active, revision: after.body.revision, client_configuration: kept }
      expect(yield* when(before.etag, 200, org.hits.length)).toEqual(committed)
      expect(yield* when(after.etag, 304, org.hits.length)).toEqual(committed)
      expect(yield* visibility).toEqual({ status: "restricted" })

      const allowed = yield* prompt(fixture, request, "bash", shell(command), deniedTurn.id)
      const send = yield* allowed.send.pipe(Effect.forkScoped)
      const ask = yield* pollWithTimeout(
        pending(request, allowed.id),
        "inference never reached tool approval after the clear",
        "15 seconds",
      )
      expect(ask).toMatchObject({ managed: { revision: after.body.revision }, always: [] })
      expect(yield* fixture.llm.hits).toHaveLength(1)
      expect(yield* request(`/permission/${ask.id}/reply`, { reply: "once", interactive: true })).toBe(true)
      yield* Fiber.join(send)
      expect((yield* allowed.parts).at(-1)).toMatchObject({ tool: "bash", state: { status: "completed" } })
      expect(yield* Effect.promise(() => Bun.file(path.join(fixture.home, "byok-cleared.txt")).exists())).toBe(true)
      org.verify()
    }),
  timeout,
)

import { expect, test } from "bun:test"
import { OpenCode } from "@opencode/client"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const model = { providerID: "kilo", id: "fixture/legacy-chat", variant: "default" }
const legacy = "test-legacy-credential"
const password = "test-host-password"

async function listening(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let output = ""
  for await (const chunk of stdout) {
    output += decoder.decode(chunk, { stream: true })
    const url = output.match(/"url":"(http:\/\/127\.0\.0\.1:\d+)"/)?.[1]
    if (url) return url
  }
  throw new Error("The CLI exited before binding a local port")
}

// Location activation lives in the child process, so wait for the observable signed-in status.
async function eventually<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = performance.now() + 8_000
  do {
    const value = await read().catch(() => undefined)
    if (value !== undefined && ready(value)) return value
    await Bun.sleep(30)
  } while (performance.now() < deadline)
  throw new Error("The Gateway did not finish loading")
}

test.skipIf(process.platform !== "linux")("serve keeps legacy Kilo chat working while offering managed reconnect", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo2-dual-accept-"))
  const requests: Array<string | null> = []
  using gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const pathname = new URL(request.url).pathname
      if (pathname === "/api/profile") {
        return Response.json({ user: { email: "legacy@example.test" }, organizations: [], hasPersonalAccount: true })
      }
      if (pathname.endsWith("/models")) {
        return Response.json({ data: [{
          id: model.id,
          name: "Legacy Chat",
          context_length: 16000,
          max_completion_tokens: 2000,
          supported_parameters: ["tools"],
          pricing: { prompt: "0.00001", completion: "0.00002" },
        }] })
      }
      if (pathname === "/api/defaults") return Response.json({ defaultModel: model.id })
      if (!pathname.endsWith("/chat/completions")) return new Response(null, { status: 404 })
      const token = request.headers.get("authorization")
      requests.push(token)
      if (token !== `Bearer ${legacy}`) return new Response(null, { status: 401 })
      const chunk = { id: "chatcmpl-test", object: "chat.completion.chunk", created: 1, model: model.id }
      return new Response(
        `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { content: "legacy reply" } }] })}\n\n` +
        `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n` +
        "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  let child: Bun.Subprocess<"pipe", "pipe", "ignore"> | undefined
  try {
    const directory = join(root, "workspace")
    await mkdir(directory)
    await writeFile(join(root, "secret-tool"), "#!/bin/sh\nexit 1\n", { mode: 0o700 })
    await writeFile(
      join(root, "gdbus"),
      "#!/bin/sh\nprintf \"(objectpath '/org/freedesktop/secrets/collection/test',)\\n\"\n",
      { mode: 0o700 },
    )
    const data = join(root, "data")
    await mkdir(join(data, "kilo2"), { recursive: true })
    await writeFile(join(data, "kilo2", "auth.json"), JSON.stringify({ kilo: { type: "api", key: legacy } }), { mode: 0o600 })
    const binary = process.env.KILO_MANAGED_ACCOUNT_TEST_BINARY
    const entry = binary ? [binary] : [process.execPath, join(import.meta.dir, "../src/index.ts")]
    child = Bun.spawn([...entry, "serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: directory,
      env: {
        PATH: `${root}:${process.env.PATH}`,
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
        HOME: root,
        XDG_DATA_HOME: data,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_CACHE_HOME: join(root, "cache"),
        XDG_STATE_HOME: join(root, "state"),
        KILO_CLI_UTS_ENVIRONMENT: "development",
        KILO_CLI_MANAGED_ACCOUNT_WIRE: "1",
        KILO_SERVER_PASSWORD: password,
        KILO_API_URL: gateway.url.origin,
        KILO_AI_GATEWAY_URL: gateway.url.origin + "/api/gateway/v1",
        KILO_DISABLE_MODELS_FETCH: "1",
        KILO_TELEMETRY_LEVEL: "off",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    })
    const client = OpenCode.make({
      baseUrl: await listening(child.stdout),
      headers: { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    })
    const location = { directory }
    const rpc = client.rpc(KiloGatewayRpc.Definition)
    const auth = await eventually(() => rpc.authStatus({}, { location }), (result) => result.legacyAccount === true)
    expect(auth).toMatchObject({ authenticated: true, legacyAccount: true, uts: { state: "signed_out", version: null } })
    expect((await client.integration.get({ integrationID: "kilo", location })).data.methods).toContainEqual(
      expect.objectContaining({ id: "loopback", type: "oauth" }),
    )
    expect((await rpc.models({}, { location })).map((entry) => entry.id)).toContain(model.id)
    const session = await client.session.create({ title: "Legacy chat", location, model })
    await client.session.prompt({ sessionID: session.id, text: "Reply once." })
    await client.session.wait({ sessionID: session.id })
    const messages = await client.session.context({ sessionID: session.id })
    expect(messages).toContainEqual(expect.objectContaining({
      type: "assistant",
      content: expect.arrayContaining([expect.objectContaining({ type: "text", text: "legacy reply" })]),
    }))
    expect(requests).toEqual([`Bearer ${legacy}`])
  } finally {
    child?.kill()
    await child?.exited
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)

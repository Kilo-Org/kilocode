import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { secretServiceTools } from "../fixture/uts-process"

const entry = join(import.meta.dir, "../../src/index.ts")
const persisted = {
  "kilo/": { type: "api", key: "fixture-kilo-key", futureField: { opaque: [1, 2] } },
  anthropic: { type: "api", key: "fixture-anthropic-key" },
  unknown: { type: "future-credential", value: "opaque" },
}
const injected = {
  "kilo//": { type: "api", key: "fixture-injected-kilo-key" },
  anthropic: { type: "api", key: "fixture-injected-anthropic-key" },
}
const password = "fixture-server-password"
const linux = test.skipIf(process.platform !== "linux")

type Row = { id: string; label: string; value: string; time_updated: number }

async function withServe(
  issuer: "uts" | "legacy",
  content: typeof injected | undefined,
  check: (fixture: {
    rows: (integration: string) => Row[]
    file: string
    mutate: (method: "PATCH" | "DELETE", id: string) => Promise<{ status: number; body: string }>
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "kilo-uts-credential-"))
  const data = join(root, "data")
  const file = join(data, "kilo", "auth.json")
  const database = join(root, "credential.sqlite")
  await mkdir(join(data, "kilo"), { recursive: true })
  const original = JSON.stringify(persisted, null, 2) + "\n"
  await writeFile(file, original, { mode: 0o600 })
  const tools = issuer === "uts" ? secretServiceTools() : undefined
  const child = Bun.spawn(
    [process.execPath, "--conditions=browser", entry, "serve", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_CACHE_HOME: join(root, "cache"),
        XDG_STATE_HOME: join(root, "state"),
        XDG_DATA_HOME: data,
        KILO_DB: database,
        KILO_API_URL: "http://127.0.0.1:1",
        KILO_SERVER_PASSWORD: password,
        KILO_CLI_TOKEN_ISSUER: issuer,
        ...(tools && { ...tools.env, KILO_CLI_MANAGED_ACCOUNT_WIRE: "1" }),
        KILO_TEST_MANAGED_CONFIG_DIR: join(root, "managed"),
        KILO_DISABLE_DEFAULT_PLUGINS: "true",
        KILO_DISABLE_MODELS_FETCH: "true",
        KILO_DISABLE_AUTOUPDATE: "true",
        KILO_DISABLE_LSP_DOWNLOAD: "true",
        OTEL_SDK_DISABLED: "true",
        DO_NOT_TRACK: "1",
        KILO_TELEMETRY_LEVEL: "off",
        ...(content && { KILO_AUTH_CONTENT: JSON.stringify(content) }),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  if (tools) void child.exited.then(tools.dispose)
  const stderr = new Response(child.stderr).text()
  try {
    const base = await listening(child.stdout)
    if (!base) throw new Error(`CLI exited before listening: ${await stderr}`)
    const mutate = async (method: "PATCH" | "DELETE", id: string) => {
      const url = new URL(`/api/credential/${encodeURIComponent(id)}`, base)
      url.searchParams.set("location[directory]", root)
      const response = await fetch(url, {
        method,
        headers: {
          authorization: `Basic ${btoa(`kilo:${password}`)}`,
          "x-kilo-directory": root,
          ...(method === "PATCH" && { "content-type": "application/json" }),
        },
        ...(method === "PATCH" && { body: JSON.stringify({ label: "Renamed" }) }),
        signal: AbortSignal.timeout(5_000),
      })
      return { status: response.status, body: await response.text() }
    }
    expect(await mutate("DELETE", "cred_missing")).toEqual(ok)
    expect(await readFile(file, "utf8")).toBe(original)
    using db = new Database(database, { readonly: true })
    const query = db.query<Row, [string]>(
      "SELECT id, label, value, time_updated FROM credential WHERE integration_id = ?",
    )
    await check({ rows: (integration) => query.all(integration), file, mutate })
  } finally {
    child.kill("SIGKILL")
    await child.exited
    await rm(root, { recursive: true, force: true })
  }
}

async function listening(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder()
  let output = ""
  for await (const chunk of stdout) {
    output += decoder.decode(chunk, { stream: true })
    const url = output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
    if (url) return url
  }
}

const ok = { status: 204, body: "" }
const refusal = { status: 403, body: JSON.stringify({ error: "not_available_in_this_mode" }) }

linux(
  "managed native credential mutations preserve an imported Kilo row and legacy auth",
  async () => {
    await withServe("uts", undefined, async ({ rows, file, mutate }) => {
      const [kilo, ...duplicates] = rows("kilo")
      const [other] = rows("anthropic")
      if (!kilo || !other || duplicates.length > 0)
        throw new Error("Expected the server to import the fixture credentials")
      expect(kilo.label).toBe("Imported")
      const original = await readFile(file, "utf8")
      const patched = await mutate("PATCH", kilo.id)
      const deleted = await mutate("DELETE", kilo.id)
      expect({ patched, deleted, rows: rows("kilo"), file: await readFile(file, "utf8") }).toEqual({
        patched: refusal,
        deleted: refusal,
        rows: [kilo],
        file: original,
      })

      expect(await mutate("PATCH", other.id)).toEqual(ok)
      expect(rows("anthropic")).toMatchObject([{ id: other.id, label: "Renamed" }])
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual(persisted)
      expect(await mutate("DELETE", other.id)).toEqual(ok)
      expect(rows("anthropic")).toEqual([])
      expect(rows("kilo")).toEqual([kilo])
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        "kilo/": persisted["kilo/"],
        unknown: persisted.unknown,
      })
    })
  },
  20_000,
)

linux(
  "managed native credential mutations leave injected Kilo credentials isolated and unchanged",
  async () => {
    await withServe("uts", injected, async ({ rows, file, mutate }) => {
      const original = await readFile(file, "utf8")
      const storedKilo = rows("kilo")
      const storedOther = rows("anthropic")
      const kilo = `cred_env_${Buffer.from("kilo").toString("base64url")}`
      const other = `cred_env_${Buffer.from("anthropic").toString("base64url")}`
      const deleted = await mutate("DELETE", kilo)
      const patched = await mutate("PATCH", kilo)
      expect({ deleted, patched }).toEqual({ deleted: refusal, patched: refusal })
      expect(await mutate("DELETE", other)).toEqual(ok)
      expect(rows("kilo")).toEqual(storedKilo)
      expect(rows("anthropic")).toEqual(storedOther)
      expect(await readFile(file, "utf8")).toBe(original)
    })
  },
  20_000,
)

linux(
  "managed native credential mutations leave the imported Kilo row unchanged",
  async () => {
    await withServe("legacy", undefined, async ({ rows, file, mutate }) => {
      const [kilo] = rows("kilo")
      if (!kilo) throw new Error("Expected the server to import a Kilo credential")
      const original = await readFile(file, "utf8")
      expect(await mutate("PATCH", kilo.id)).toEqual(refusal)
      expect(await mutate("DELETE", kilo.id)).toEqual(refusal)
      expect(rows("kilo")).toMatchObject([{ id: kilo.id }])
      expect(await readFile(file, "utf8")).toBe(original)
    })
  },
  20_000,
)

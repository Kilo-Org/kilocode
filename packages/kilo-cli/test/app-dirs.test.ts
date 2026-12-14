import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { MigrateCopy } from "../src/migrate/copy"

const entry = path.join(import.meta.dir, "../src/index.ts")

// Every process the host starts keeps its config, data, cache, state and tmp in the `kilo` directories, the ones Kilo
// v1 uses, and creates nothing in upstream's `opencode` or the earlier `kilo2` directories. The CLI, the background
// service it spawns and a `serve --stdio` server boot with a temporary HOME and TMPDIR.
test("a boot without XDG variables keeps everything under the kilo directories of HOME", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-")))
  try {
    const paths = await boot(root, {})
    const expected = {
      data: path.join(root, ".local/share/kilo"),
      config: path.join(root, ".config/kilo"),
      cache: path.join(root, ".cache/kilo"),
      state: path.join(root, ".local/state/kilo"),
      tmp: path.join(root, "tmp/kilo"),
    }
    expect(paths).toMatchObject({
      ...expected,
      bin: path.join(expected.cache, "bin"),
      log: path.join(expected.data, "log"),
      repos: path.join(expected.data, "repos"),
      // The Kilo file name of a run from source (channel `local`), not upstream's.
      db: path.join(expected.data, "kilo-local.db"),
    })
    await created(expected)
    expect(await strays(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)

test("a boot with XDG variables keeps everything under the kilo directories of XDG", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-xdg-")))
  try {
    const paths = await boot(root, {
      XDG_DATA_HOME: path.join(root, "xdg/data"),
      XDG_CONFIG_HOME: path.join(root, "xdg/config"),
      XDG_CACHE_HOME: path.join(root, "xdg/cache"),
      XDG_STATE_HOME: path.join(root, "xdg/state"),
    })
    const expected = {
      data: path.join(root, "xdg/data/kilo"),
      config: path.join(root, "xdg/config/kilo"),
      cache: path.join(root, "xdg/cache/kilo"),
      state: path.join(root, "xdg/state/kilo"),
      tmp: path.join(root, "tmp/kilo"),
    }
    expect(paths).toMatchObject({ ...expected, db: path.join(expected.data, "kilo-local.db") })
    await created(expected)
    expect(await strays(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 120_000)

// The boot step strips shell newlines from HOME and the XDG bases (cleanEnv) before util/global loads. An
// XDG_STATE_HOME that is only a newline becomes empty and must be treated as unset: the state directory falls
// back to the default under HOME, like roots()'s `||`, instead of a relative `kilo` in the process CWD.
test("a newline-only XDG_STATE_HOME falls back to the default state directory", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-nl-")))
  const cwd = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-cwd-")))
  try {
    const env = environment(root, { XDG_STATE_HOME: "\n" })
    await mkdir(env.TMPDIR, { recursive: true })
    const paths = parse(await cliIn(cwd, env, "debug", "paths"))
    expect(paths.state).toBe(path.join(root, ".local/state/kilo"))
    // No stray relative `kilo` directory created in the process working directory.
    expect(await readdir(cwd)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(cwd, { recursive: true, force: true })
  }
}, 60_000)

// A trailing newline on HOME (e.g. `export HOME=$(cmd)`) is stripped before the paths resolve, so they sit under
// the cleaned HOME instead of a "<home>\n" directory that fails at startup.
test("a trailing newline on HOME is stripped before the directories resolve", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-home-nl-")))
  try {
    const env = environment(root, {})
    env.HOME = root + "\n"
    env.USERPROFILE = root + "\n"
    await mkdir(env.TMPDIR, { recursive: true })
    const paths = parse(await cli(env, "debug", "paths"))
    expect(paths.data).toBe(path.join(root, ".local/share/kilo"))
    expect(paths.state).toBe(path.join(root, ".local/state/kilo"))
    // The reported home is the cleaned value, so `~` expansion and provider credential paths resolve cleanly.
    expect(paths.home).toBe(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

// KILO_TEST_HOME is translated to OPENCODE_TEST_HOME (trimmed), which overrides the reported home directory.
test("KILO_TEST_HOME overrides the reported home directory", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-testhome-")))
  const testHome = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-th-")))
  try {
    const paths = parse(await cli(environment(root, { KILO_TEST_HOME: `  ${testHome}  ` }), "debug", "paths"))
    expect(paths.home).toBe(testHome)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(testHome, { recursive: true, force: true })
  }
}, 60_000)

test("KILO_CONFIG_DIR and KILO2_CONFIG_DIR leave the global config directory in place", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-config-")))
  try {
    const config = path.join(root, "custom-config")
    for (const name of ["KILO_CONFIG_DIR", "KILO2_CONFIG_DIR"]) {
      const result = await cli(environment(root, { [name]: config }), "debug", "paths")
      expect(parse(result).config).toBe(path.join(root, ".config/kilo"))
      expect(parse(result).data).toBe(path.join(root, ".local/share/kilo"))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

// The store is `kilo.db`, the file Kilo v1 uses. On a machine with v1 data every process the host starts (the CLI, the
// background service and a `serve --stdio` server) runs on an in-memory store until the user confirms the move, so the
// v2 schema migrations, the `auth.json` import and upstream's startup conversion never touch v1's files. "Not ready"
// ends the run without confirming, so a second start must find everything as it was. KILO_CONFIG and KILO_CONFIG_DIR
// name v1's config the way Kilo Desktop does, and are only read.
test("on a machine with Kilo v1 data the host keeps kilo.db and auth.json byte for byte, across starts", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-v1-")))
  try {
    const data = path.join(root, ".local/share/kilo")
    const config = path.join(root, ".config/kilo")
    await mkdir(data, { recursive: true })
    await mkdir(config, { recursive: true })
    const store = path.join(data, "kilo.db")
    const db = new Database(store)
    for (const table of ["session", "message", "part", "project", "event", "kilo_board"])
      db.run(`CREATE TABLE ${table} (id TEXT, data TEXT)`)
    db.run("INSERT INTO session VALUES ('ses_v1', '{}')")
    db.close()
    await Promise.all([
      Bun.write(path.join(data, "auth.json"), JSON.stringify({ kilo: { type: "api", key: "v1-key" } })),
      Bun.write(path.join(data, "mcp-auth.json"), JSON.stringify({ server: { tokens: { accessToken: "v1" } } })),
      Bun.write(path.join(config, "kilo.json"), JSON.stringify({ model: "kilo/v1" })),
    ])
    const files = [store, "auth.json", "mcp-auth.json"].map((name) => path.resolve(data, name))
    files.push(path.join(config, "kilo.json"))
    const bytes = () => Promise.all(files.map((file) => Bun.file(file).bytes()))
    const before = await bytes()
    const env = { KILO_DISABLE_CHANNEL_DB: "1", KILO_CONFIG: path.join(config, "kilo.json"), KILO_CONFIG_DIR: config }
    // The store's own files (-wal, -shm, journal) and the install record: nothing beside the store appears, and the
    // move is never confirmed.
    const beside = async () =>
      (await readdir(data)).filter((name) => name.startsWith("kilo") || name === "v2-install.json").toSorted()

    expect((await boot(root, env)).db).toBe(":memory:")
    expect(await bytes()).toEqual(before)
    expect(await beside()).toEqual(["kilo.db"])

    // A running v1 app keeps writing kilo.db in WAL mode while v2 starts again.
    const app = new Database(store)
    app.run("PRAGMA journal_mode = WAL")
    app.run("PRAGMA wal_autocheckpoint = 0")
    app.run("INSERT INTO session VALUES ('ses_running', '{}')")
    try {
      const running = [...(await bytes()), await Bun.file(`${store}-wal`).bytes()]
      const names = await beside()
      expect((await boot(root, env)).db).toBe(":memory:")
      expect([...(await bytes()), await Bun.file(`${store}-wal`).bytes()]).toEqual(running)
      expect(await beside()).toEqual(names)
    } finally {
      app.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 240_000)

// KILO_DB names the session store, and a Kilo v1 store there stops the start before anything opens it. No database of
// an earlier kilo2 or upstream build is adopted.
test("KILO_DB names the store and refuses a Kilo v1 store; earlier build files stay where they are", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-db-")))
  try {
    const data = path.join(root, ".local/share/kilo")
    await mkdir(data, { recursive: true })
    const earlier = new Database(path.join(data, "opencode-local.db"))
    earlier.run("CREATE TABLE session_v2 (id TEXT)")
    earlier.run("INSERT INTO session_v2 VALUES ('ses_earlier')")
    earlier.close()
    expect(parse(await cli(environment(root, {}), "debug", "paths")).db).toBe(path.join(data, "kilo-local.db"))
    expect(await Bun.file(path.join(data, "kilo-local.db")).exists()).toBe(false)

    const custom = path.join(root, "custom.db")
    expect(parse(await cli(environment(root, { KILO_DB: custom }), "debug", "paths")).db).toBe(custom)

    const v1 = path.join(root, "v1.db")
    const db = new Database(v1)
    for (const table of ["session", "message", "part", "project", "kilo_board"]) db.run(`CREATE TABLE ${table} (id TEXT)`)
    db.close()
    const before = await Bun.file(v1).bytes()
    const refused = Bun.spawn([process.execPath, entry, "debug", "paths"], {
      cwd: path.dirname(import.meta.dir),
      env: environment(root, { KILO_DB: v1 }),
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stderr, code] = await Promise.all([new Response(refused.stderr).text(), refused.exited])
    expect(code).not.toBe(0)
    expect(stderr).toContain("is a Kilo v1 session store")
    expect(await Bun.file(v1).bytes()).toEqual(before)
    expect((await readdir(root)).filter((name) => name.startsWith("v1.db"))).toEqual(["v1.db"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

// `import v1` no longer imports: it only points to `kilo migrate`, which moves the store through the server. VS Code's
// startup offer still runs it with its old flags until Plan step 13, so those parse and get the same message.
test("import v1 refuses and points to kilo migrate, and the v1 store stays byte for byte", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-import-")))
  try {
    const data = path.join(root, ".local/share/kilo")
    await mkdir(data, { recursive: true })
    const store = path.join(data, "kilo.db")
    const db = new Database(store)
    for (const table of ["session", "message", "part", "project", "kilo_board"]) db.run(`CREATE TABLE ${table} (id TEXT)`)
    db.close()
    const before = await Bun.file(store).bytes()
    const env = environment(root, { KILO_DISABLE_CHANNEL_DB: "1" })
    await mkdir(env.TMPDIR, { recursive: true })
    const child = Bun.spawn([process.execPath, entry, "import", "v1", "--since", "14d", "--config"], {
      cwd: path.dirname(import.meta.dir),
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
    expect(code).toBe(1)
    expect(stderr).toContain(MigrateCopy.text("cli.import.v1.moved", { command: "kilo migrate" }))
    expect(await Bun.file(store).bytes()).toEqual(before)
    expect((await readdir(data)).filter((name) => name.startsWith("kilo"))).toEqual(["kilo.db"])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

// The TUI's local plugins come from the project's `.kilo/plugins`, as its config does. `plugin list` runs the same
// discovery as the TUI, in the host process: a plugin in upstream's `.opencode`, `.kilo2` or Kilo Code's
// `.kilocode` is not listed, and the run writes nothing into the project: no new directory, and no file in the
// fixture directories that already exist.
test("plugin list reads the project's local plugins from .kilo only", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-plugins-")))
  const project = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-app-dirs-project-")))
  try {
    using backend = fixture()
    const env = environment(root, { KILO_API_URL: backend.url })
    await mkdir(env.TMPDIR, { recursive: true })
    await mkdir(path.join(project, ".git"))
    const names = [".kilo", ".opencode", ".kilo2", ".kilocode"]
    await Promise.all(
      names.map((name) =>
        Bun.write(path.join(project, name, "plugins", `from-${name.slice(1)}`, "tui.ts"), "export default {}\n"),
      ),
    )
    // Every entry of the project, so a write into an existing `.opencode`, `.kilo2` or `.kilocode` also shows.
    const listing = async () => (await readdir(project, { recursive: true })).toSorted()
    const before = await listing()

    const output = await cliIn(project, env, "plugin", "list", "--standalone")

    expect(output).toContain(path.join(project, ".kilo", "plugins", "from-kilo"))
    for (const name of names.slice(1)) expect(output).not.toContain(path.join(project, name, "plugins"))
    expect(await listing()).toEqual(before)
    expect(await strays(root)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(project, { recursive: true, force: true })
  }
}, 120_000)

// Runs `debug paths`, a background service lifecycle with one Location boot, and a `serve --stdio` server with one
// Location boot. Returns the paths the CLI reports.
async function boot(root: string, xdg: Record<string, string>) {
  using backend = fixture()
  const env = environment(root, { ...xdg, KILO_API_URL: backend.url })
  await mkdir(env.TMPDIR, { recursive: true })
  const paths = parse(await cli(env, "debug", "paths"))
  try {
    // A free port, so the test does not meet another service on the default port.
    const port = free()
    await cli(env, "service", "set", "port", String(port))
    const url = await cli(env, "service", "start")
    await plugins(url, root, await cli(env, "service", "get", "password"))
  } finally {
    await cli(env, "service", "stop").catch(() => undefined)
  }
  await stdio(env, root)
  return paths
}

function environment(root: string, extra: Record<string, string>) {
  // The test preload isolates XDG for in-process tests; a host boot must not inherit it, or any directory override.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("XDG_") && !/^(OPENCODE|KILO2?)_/.test(key)),
  )
  return {
    ...inherited,
    HOME: root,
    USERPROFILE: root,
    // os.tmpdir() reads TMPDIR on POSIX and TEMP or TMP on Windows.
    TMPDIR: path.join(root, "tmp"),
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    ...extra,
  }
}

// The package directory, so its bunfig.toml preload compiles the TUI modules the CLI imports. The service
// inherits it.
async function cli(env: Record<string, string | undefined>, ...args: string[]) {
  return cliIn(path.dirname(import.meta.dir), env, ...args)
}

async function cliIn(cwd: string, env: Record<string, string | undefined>, ...args: string[]) {
  const child = Bun.spawn([process.execPath, entry, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(code, stderr).toBe(0)
  return stdout.trim()
}

async function stdio(env: Record<string, string | undefined>, root: string) {
  const child = Bun.spawn([process.execPath, entry, "serve", "--stdio"], {
    cwd: path.dirname(import.meta.dir),
    env: { ...env, OPENCODE_SERVER_PASSWORD: "secret" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  try {
    const reader = child.stdout.getReader()
    const line = async (buffer = ""): Promise<string> => {
      if (buffer.includes("\n")) return buffer.slice(0, buffer.indexOf("\n"))
      const chunk = await reader.read()
      if (chunk.done) return buffer
      return line(buffer + new TextDecoder().decode(chunk.value))
    }
    const url = (JSON.parse(await line()) as { url: string }).url
    reader.releaseLock()
    await plugins(url, root, "secret")
  } finally {
    child.stdin.end()
    await child.exited
  }
}

// The first request boots the Location (database, plugins, locks); its plugins activate shortly after.
async function plugins(url: string, directory: string, password: string, remaining = 100): Promise<unknown[]> {
  const body = await fetch(new URL(`/api/plugin?location[directory]=${encodeURIComponent(directory)}`, url), {
    headers: { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    signal: AbortSignal.timeout(10_000),
  }).then((response) => response.json())
  if (body.data.length > 0 || remaining === 0) return body.data
  await Bun.sleep(100)
  return plugins(url, directory, password, remaining - 1)
}

function parse(output: string) {
  return Object.fromEntries(
    output.split("\n").map((line) => {
      const [key, ...value] = line.trim().split(/\s+/)
      return [key, value.join(" ")]
    }),
  )
}

function free() {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const port = probe.port
  probe.stop(true)
  return port
}

async function created(expected: Record<string, string>) {
  const listed = await Promise.all(
    Object.values(expected).map((directory) => readdir(directory).catch(() => undefined)),
  )
  expect(listed.every((entries) => entries !== undefined)).toBe(true)
  // The boot wrote the database and the log into the kilo data directory.
  expect(await readdir(expected.data)).toEqual(expect.arrayContaining(["kilo-local.db", "log"]))
  expect((await readdir(path.join(expected.data, "log"))).some((name) => name.endsWith(".log"))).toBe(true)
}

// Every directory under the root that is named after upstream's or the earlier kilo2 app directory, or after a project
// directory.
async function strays(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && ["opencode", "kilo2", ".opencode", ".kilo", ".kilo2", ".kilocode"].includes(entry.name),
    )
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .toSorted()
}

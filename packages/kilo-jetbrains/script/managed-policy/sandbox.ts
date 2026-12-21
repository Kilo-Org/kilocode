import { Database } from "bun:sqlite"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { release } from "node:os"
import { organizationID, type ManagedPolicyFixture } from "../../../kilo-vscode/tests/managed-policy-e2e/fixture"
import type { UiScenario } from "../../../kilo-vscode/tests/managed-policy-e2e/scenarios"

const pkg = resolve(import.meta.dir, "../..")
const platform = `${process.platform}-${process.arch}`
const path = "/usr/bin:/bin:/usr/sbin:/sbin"

export class Failure extends Error {}

export function check(value: unknown, message: string): asserts value {
  if (!value) throw new Failure(message)
}

export function directory() {
  // IntelliJ redirects a longer .port socket to system /tmp, outside our sandbox.
  const parent = join(pkg, "build")
  check(
    realpathSync(parent) === parent && Buffer.byteLength(`${parent}/xxxxxx/.port`) <= 100,
    "Use a shorter worktree path for IntelliJ's socket",
  )
  return mkdtempSync(`${parent}/`)
}

// Do not rely on proxy environment variables: the IDE and the signed Core have their own network stacks.
export function sandbox(root: string, ide: string, ...tools: string[]) {
  check(process.platform === "darwin", "Local policy lab requires macOS sandbox-exec")
  const executables = [process.execPath, ...tools].map((file) => `(literal ${JSON.stringify(realpathSync(file))})`)
  return [
    "/usr/bin/sandbox-exec",
    "-p",
    `(version 1)
    (allow default)
    (deny network*)
    (allow network-outbound (remote ip "localhost:*"))
    (allow network-bind network-inbound (local ip "localhost:*"))
    (allow network-bind network-inbound (local unix-socket (subpath ${JSON.stringify(root)})))
    (deny appleevent-send)
    (deny process-exec (literal "/usr/bin/open"))
    (deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc")
                      (global-name "com.apple.security.agent"))
    (deny file-write*)
    (allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))
    (deny file-read-data)
    (allow file-read-data
      (subpath ${JSON.stringify(root)}) (subpath ${JSON.stringify(ide)})
      ${executables.join(" ")}
      ; macOS libignition opens / for openat(2). This literal grants no descendants.
      (literal "/") (literal "/System/Library/CoreServices/SystemVersion.plist")
      ; jspawnhelper enumerates its own open descriptors or falls back to closing every possible fd.
      (literal "/dev/fd")
      ; Headless Swing uses the macOS system UI fonts for labels and buttons.
      (literal "/System/Library/Fonts/SFNS.ttf") (literal "/System/Library/Fonts/LucidaGrande.ttc")
      (literal "/System/Library/Fonts/Helvetica.ttc") (literal "/System/Library/Fonts/HelveticaNeue.ttc")
      ; Core uses ICU for Intl.Segmenter and Date. The data versions vary by macOS release.
      (regex #"^/usr/share/icu/icudt[0-9]+[lb][.]dat$")
      (regex #"^/private/var/db/timezone/(tz/[^/]+/)?icutz/icutz[0-9]+[lb][.]dat$")
      (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))`,
  ]
}

async function hash(file: string) {
  const hasher = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(file).stream()) hasher.update(chunk)
  return hasher.digest("hex")
}

async function run(cmd: string[], cwd: string, env: Record<string, string>, label: string) {
  const child = Bun.spawn(cmd, { cwd, env, stdout: "pipe", stderr: "pipe", timeout: 60_000 })
  const [exit, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (exit !== 0 && label === "compiler") console.error(err)
  check(exit === 0, `${label} failed (exit ${exit})`)
  return out.trim()
}

export async function prepare(root: string, shell: "/bin/bash" | "/bin/zsh") {
  const gradle = await Bun.file(join(pkg, "gradle.properties")).text()
  check(/^kilo\.cli\.pinned=true$/m.test(gradle), "Refusing unpinned Gradle configuration")
  const version: string = (await Bun.file(join(pkg, "package.json")).json()).version
  const plugin = gradle.match(/^kilo\.jetbrains\.version=(.+)$/m)?.at(1)
  const zip = join(pkg, `build/distributions/kilo.jetbrains-${plugin}.zip`)
  const archive = join(pkg, `backend/build/cli-cache/${version}/${platform}/kilo-${platform}.zip`)
  const catalog = Bun.TOML.parse(await Bun.file(join(pkg, "gradle/libs.versions.toml")).text())
  check("versions" in catalog, "Missing Gradle version catalog")
  const versions = catalog.versions
  check(versions && typeof versions === "object" && "intellij-platform" in versions, "Missing IntelliJ version")
  const platformVersion = versions["intellij-platform"]
  check(typeof platformVersion === "string", "Invalid IntelliJ version")
  const ide = join(pkg, `.intellijPlatform/ides/IU-${platformVersion}`)
  check(
    [zip, archive, ide].every((file) => realpathSync(file) === file),
    "Expected local release artifacts",
  )
  const info = await Bun.file(join(ide, "Resources/product-info.json")).json()
  const launch = info.launch[0]
  const java = resolve(ide, "Resources", launch.javaExecutablePath)
  const boot = launch.bootClassPathJarNames.map((jar: string) => join(ide, "lib", jar)).join(":")
  const setup = sandbox(root, ide)
  const env = { HOME: root, CFFIXED_USER_HOME: root, TMPDIR: root, PATH: path, LANG: "en_US.UTF-8" }
  const plugins = join(root, "plugins")
  const classes = join(root, "classes")
  const modules = join(plugins, "kilo.jetbrains/lib/modules")
  const backend = join(modules, "kilo.jetbrains.backend.jar")
  const target = join(root, `kilo/cli/${version}/${platform}`)
  const binary = join(target, "bin/kilo")
  const unpack = (file: string, to: string) =>
    run(["/usr/bin/unzip", "-q", file, "-d", to], root, env, "archive extraction")
  const read = (name: string) => run(["/usr/bin/unzip", "-p", backend, name], root, env, "plugin metadata")
  const artifact = join(root, "packaged.zip")
  copyFileSync(zip, artifact)
  await unpack(artifact, plugins)
  const props = (await read("kilo.properties")).split(/\r?\n/)
  check(
    props.includes("cli.pinned=true") && props.includes(`cli.version=${version}`),
    "Plugin does not match the release pin",
  )
  check(
    !(await run(["/usr/bin/unzip", "-Z1", backend], root, env, "archive list")).split("\n").includes("kilo-cli.zip"),
    "Expected the unbundled pinned package",
  )
  const digest = await hash(archive)
  check(
    (await read("kilo-cli-checksums.properties")).split(/\r?\n/).includes(`${platform}=sha256:${digest}`),
    "Release checksum mismatch",
  )
  mkdirSync(target, { recursive: true })
  await unpack(archive, join(target, "bin"))
  writeFileSync(join(target, ".complete"), `sha256:${digest}\n`)
  const actual = await run([...setup, binary, "--version"], root, env, "release binary")
  check(actual === version, "Unexpected Core version")

  // Compile the test-only starter against the installed archive, never Gradle class directories.
  mkdirSync(join(classes, "META-INF"), { recursive: true })
  copyFileSync(join(import.meta.dir, "plugin.xml"), join(classes, "META-INF/plugin.xml"))
  copyFileSync(join(import.meta.dir, "PolicyLab.kt"), join(root, "PolicyLab.kt"))
  const jars = [...new Bun.Glob("*.jar").scanSync({ cwd: modules, absolute: true })]
  await run(
    [
      ...setup,
      java,
      `-Djava.io.tmpdir=${root}`,
      `-Duser.home=${root}`,
      "-cp",
      join(ide, "plugins/Kotlin/kotlinc/lib/*"),
      "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
      "-no-stdlib",
      "-no-reflect",
      "-jvm-target",
      "21",
      "-cp",
      [boot, ...jars].join(":"),
      "-d",
      classes,
      "PolicyLab.kt",
    ],
    root,
    env,
    "compiler",
  )
  const lib = join(plugins, "policy/lib")
  mkdirSync(lib, { recursive: true })
  await run(["/usr/bin/zip", "-qr", join(lib, "policy.jar"), "."], classes, env, "starter packaging")
  const args = launch.additionalJvmArguments.map((arg: string) => arg.replaceAll("$APP_PACKAGE/Contents", ide))
  // Resolve the developer tool once. Under sandbox-exec the system git shim can cost 500 ms per call.
  const git = realpathSync(await run(["/usr/bin/xcrun", "--no-cache", "--find", "git"], root, env, "system Git lookup"))
  check(/^\/(Applications|Library)\/.+\/usr\/bin\/git$/.test(git), "Expected a local developer Git installation")
  const guard = sandbox(root, ide, git, shell, "/bin/sh")
  const evidence = {
    plugin,
    zip: await hash(artifact),
    core: actual,
    archive: digest,
    binary: await hash(binary),
    platform,
    os: release(),
    macOS: await run(["/usr/bin/sw_vers", "-productVersion"], root, env, "macOS version"),
    shell,
    ide: info.buildNumber,
  }
  const main = launch.mainClass
  check(typeof main === "string", "Missing IDE launch entry point")
  return { root, guard, java, boot, args, main, ide, binary, plugins, git, evidence }
}

// A signed macOS Core ignores KILO_ACCOUNT_BACKEND for a new store. Start with an empty,
// owner-only store already set to file custody; only the pinned executable writes grants.
function custody(home: string) {
  const dir = join(home, "Library/Application Support/kilo-uts")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, "development.keyring.sqlite")
  writeFileSync(file, "", { flag: "wx", mode: 0o600 })
  using db = new Database(file)
  db.exec(
    "CREATE TABLE account (id INTEGER PRIMARY KEY, handle TEXT, backend TEXT); INSERT INTO account (id, backend) VALUES (1, 'file')",
  )
}

async function* replies(stream: ReadableStream<Uint8Array>) {
  let buffer = ""
  const decoder = new TextDecoder()
  for await (const part of stream) {
    const lines = (buffer + decoder.decode(part, { stream: true })).split("\n")
    buffer = lines.pop() ?? ""
    for (const line of lines) {
      if (!line.startsWith("KILO_LAB:")) continue
      const data: Record<string, string> = {}
      for (const pair of line.slice(9).trim().split(" ")) {
        const cut = pair.indexOf("=")
        if (cut > 0) data[pair.slice(0, cut)] = Buffer.from(pair.slice(cut + 1), "base64").toString()
      }
      yield data
    }
  }
}

export type Command = (action: string, value?: string) => Promise<Record<string, string>>

async function within<T>(task: Promise<T>, ms: number) {
  const timeout = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => timeout.resolve(undefined), ms)
  try {
    return await Promise.race([task, timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

async function terminate(child: Bun.PipedSubprocess, grace: number) {
  if (child.exitCode != null || child.signalCode != null) return
  child.kill("SIGTERM")
  if ((await within(child.exited, grace)) != null) return
  child.kill("SIGKILL")
  if ((await within(child.exited, grace)) != null) return
  child.unref()
  throw new Failure("IDE did not exit after SIGKILL")
}

export async function control(
  child: Bun.PipedSubprocess,
  test: (command: Command) => Promise<void>,
  limit = { ready: 100_000, command: 40_000, shutdown: 10_000, grace: 2_000 },
) {
  // Cancel both reads even if another process inherited a pipe and keeps it open.
  const controller = new AbortController()
  const pipe = (stream: ReadableStream<Uint8Array>) =>
    stream.pipeThrough(new TransformStream<Uint8Array>(), { signal: controller.signal })
  const diagnostics = new Response(pipe(child.stderr)).text().then(
    (text) => {
      const labels = text.match(
        /[\w.]+(?:Exception|Error)\b|Unknown command|Operation not permitted|Address already in use|Permission denied|No such file or directory/g,
      )
      return [...new Set(labels)].slice(0, 6).join(", ")
    },
    () => "stderr unavailable",
  )
  const responses = replies(pipe(child.stdout))
  const exchange: Command = async (action, value = "") => {
    if (action !== "ready") {
      await child.stdin.write(`${action}\t${value}\n`)
      await child.stdin.flush()
    }
    const next = await responses.next()
    if (next.done) throw new Failure(`IDE stopped during ${action} (exit ${await child.exited}): ${await diagnostics}`)
    check(!next.value.error, `IDE ${action}: ${next.value.error}`)
    return next.value
  }
  let stopping: Promise<void> | undefined
  const command: Command = async (action, value) => {
    controller.signal.throwIfAborted()
    const ms = action === "ready" ? limit.ready : limit.command
    const data = await within(exchange(action, value), ms)
    if (data) return data
    const error = new Failure(`IDE ${action} timed out after ${ms}ms`)
    controller.abort(error)
    stopping = terminate(child, limit.grace)
    throw error
  }
  try {
    await test(command)
  } finally {
    try {
      if (!stopping) await within(Promise.all([child.stdin.end(), child.exited]), limit.shutdown)
    } finally {
      controller.abort()
      await (stopping ?? terminate(child, limit.grace))
    }
  }
}

export async function drive(
  build: Awaited<ReturnType<typeof prepare>>,
  fixture: ManagedPolicyFixture,
  session: string,
  page: UiScenario | undefined,
  test: (command: Command) => Promise<void>,
) {
  const home = fixture.env.HOME
  const config = join(home, "ide")
  const workspace = fixture.workspace
  const env: Record<string, string> = {
    ...fixture.env,
    CFFIXED_USER_HOME: home,
    TMPDIR: join(home, "tmp"),
    PATH: `${home}/bin:${dirname(build.git)}:${path}`,
    LANG: "en_US.UTF-8",
    SHELL: build.evidence.shell,
    ZDOTDIR: home,
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "1",
    KILO_DISABLE_CLAUDE_CODE: "1",
    KILO_DISABLE_MODELS_FETCH: "1",
    // Project plugin discovery normally tries to install @kilocode/plugin. These probes are
    // dependency-free; never wait for registry retries, share caches, or read a host npmrc.
    npm_config_offline: "true",
    npm_config_fetch_retries: "0",
    npm_config_cache: join(home, "npm"),
    npm_config_userconfig: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: `${dirname(home)}:${build.root}/kilo`,
    ...(session === "apply-patch" && { KILO_E2E_LLM_URL: `${fixture.serverBase}/api/v1` }),
    ...(session === "code-mode" && { KILO_EXPERIMENTAL_CODE_MODE: "1" }),
    ...(session === "custom-tools" && { KILO_DISABLE_PROJECT_CONFIG: "0", KILO_PURE: "0" }),
  }
  // Bundle only the existing stdio server fixture inside the sandbox, not Core or any repo CLI.
  const cli = JSON.parse(fixture.env.KILO_CONFIG_CONTENT)
  cli.snapshot = false
  if (session === "indexing") cli.indexing = { enabled: true }
  if (cli.mcp.local) {
    const entry = cli.mcp.local.command[1]
    check(
      realpathSync(entry) === join(pkg, "../opencode/test/fixture/mcp-lifecycle-stdio.ts"),
      "Unexpected stdio fixture",
    )
    const result = await Bun.build({ entrypoints: [entry], target: "bun" })
    check(result.success && result.outputs.length === 1, "Cannot stage local MCP fixture")
    const server = join(home, "stdio.js")
    await Bun.write(server, result.outputs[0])
    cli.mcp.local.command = [process.execPath, server]
  }
  env.KILO_CONFIG_CONTENT = JSON.stringify(cli)
  mkdirSync(env.TMPDIR)
  mkdirSync(config)
  mkdirSync(join(workspace, ".idea"), { recursive: true })
  custody(home)
  // Unscoped requests use the plugin's own cwd, not the project. Both must stop config discovery
  // before reaching the surrounding checkout, especially when enabling project custom tools.
  const init = (dir: string) =>
    run([...build.guard, build.git, "init", "--template=", "-q", dir], workspace, env, "workspace")
  await init(workspace)
  if (session === "custom-tools") await init(join(build.root, "kilo/cwd"))
  const account = (...args: string[]) =>
    run([...build.guard, build.binary, "account", ...args], workspace, env, "synthetic enrollment")
  if (!page?.loginOnly) {
    await account("login", "--device")
    await account("select-organization", organizationID, "--device")
  }
  if (page) fixture.setPolicy(page.policy)
  rmSync(join(home, "data/kilo/managed-permissions-v1"), { recursive: true, force: true })

  const child = Bun.spawn(
    [
      ...build.guard,
      build.java,
      ...build.args,
      "-Xmx3g",
      "-Djava.awt.headless=true",
      "-Dsplash=false",
      "-Djava.net.preferIPv4Stack=true",
      `-Duser.home=${home}`,
      `-Djava.io.tmpdir=${env.TMPDIR}`,
      `-Didea.home.path=${build.ide}`,
      `-Didea.plugins.path=${build.plugins}`,
      `-Didea.config.path=${config}`,
      `-Didea.system.path=${build.root}`,
      `-Didea.log.path=${home}/log`,
      "-Didea.trust.all.projects=true",
      "-Didea.suppress.statistics.report=true",
      "-Didea.no.platform.update=true",
      "-Dij.load.shell.env=false",
      "-Didea.plugin.in.sandbox.mode=true",
      "-cp",
      build.boot,
      build.main,
      "kilo-policy",
      workspace,
      build.binary,
    ],
    { cwd: home, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  await control(child, async (command) => {
    const ready = await command("ready")
    check(
      ready.version === build.evidence.core && ready.org === (page?.loginOnly ? "" : organizationID),
      "Unexpected running Core or selected organization",
    )
    if (page?.loginOnly) await command("login")
    await test(command)
  })
}

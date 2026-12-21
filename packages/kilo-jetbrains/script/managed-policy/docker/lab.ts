#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const STATE = process.env.KILO_LAB_STATE ?? "/state"
const IDEA = "/opt/idea"
const STEROID = "/opt/mcp-steroid"
const LAB = "/lab"
const WORK = "/work"
const DISPLAY = ":99"
const VNC = 5999
const WEB = 6080
const MCP = 6315
const PORT = 6335
const SIZE = "1440x900"
const POSIX = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

const log = (message: string) => console.log(`[kilo-policy-lab] ${message}`)
const check = (condition: unknown, message: string): asserts condition => {
  if (!condition) throw new Error(message)
}
const sha256 = async (path: string) => {
  const hash = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest("hex")
}

async function exec(cmd: string[], options: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const child = Bun.spawn(cmd, {
    cwd: options.cwd ?? STATE,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeout ?? 120_000,
  })
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, out, err }
}

async function must(cmd: string[], options: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const result = await exec(cmd, options)
  check(result.code === 0, `${cmd[0]} exited ${result.code}: ${(result.err || result.out).trim().slice(0, 600)}`)
  return result.out
}

function paths() {
  return {
    config: join(STATE, "config"),
    system: join(STATE, "system"),
    log: join(STATE, "log"),
    plugins: join(STATE, "config/plugins"),
    downloads: join(STATE, "downloads"),
    home: join(STATE, "home"),
    project: join(STATE, "project"),
    run: join(STATE, "run"),
    evidence: join(STATE, "evidence.json"),
  }
}

function prepareState() {
  const layout = paths()
  for (const dir of [
    layout.config,
    layout.system,
    layout.log,
    layout.plugins,
    layout.downloads,
    layout.home,
    layout.project,
    layout.run,
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  return layout
}

function prepareIdeaConfig() {
  const layout = prepareState()
  writeFileSync(
    join(STATE, "idea.properties"),
    [
      `idea.config.path=${layout.config}`,
      `idea.plugins.path=${layout.plugins}`,
      `idea.system.path=${layout.system}`,
      `idea.log.path=${layout.log}`,
      "idea.initially.ask.config=false",
      "idea.show.tips.on.startup.default.value=false",
      "platform.feedback=false",
      "csat.survey.enabled=false",
      "editor.ux.survey.enabled=false",
      "mcp.steroid.server.host=127.0.0.1",
      `mcp.steroid.server.port=${MCP}`,
      "mcp.steroid.dialog.killer.enabled=false",
      "",
    ].join("\n"),
  )
  const source = ["idea64.vmoptions", "idea.vmoptions"].map((name) => join(IDEA, "bin", name)).find(existsSync)
  const base = source ? readFileSync(source, "utf8").trimEnd().split("\n") : []
  const extra = [
    "-Xmx3g",
    "-Djava.awt.headless=false",
    "-Dsun.java2d.uiScale=1.0",
    `-Duser.home=${layout.home}`,
    "-Dide.ui.non.modal.settings.window=true",
    "-Didea.trust.all.projects=true",
    "-Dide.trust.notification.enabled=false",
    "-Dfile.encoding=UTF-8",
  ].filter((line) => !base.some((existing) => existing.includes(line.split("=")[0] + "=") || existing === line))
  writeFileSync(join(STATE, "idea.vmoptions"), [...base, ...extra, ""].join("\n"))
  return layout
}

function baseEnv(home: string) {
  return {
    HOME: home,
    USER: "ideuser",
    LOGNAME: "ideuser",
    PATH: `${join(IDEA, "jbr/bin")}:${POSIX}`,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    DISPLAY,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(STATE, "run/bus")}`,
    XDG_RUNTIME_DIR: join(STATE, "run"),
    IDEA_PROPERTIES: join(STATE, "idea.properties"),
    IDEA_VM_OPTIONS: join(STATE, "idea.vmoptions"),
  }
}

export function extractProperties(text: string) {
  return Object.fromEntries(
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  )
}

async function installPlugin(zipPath: string, coreArchive?: string) {
  const layout = prepareIdeaConfig()
  check(existsSync(zipPath), `Missing plugin archive: ${zipPath}`)
  const zipSha = await sha256(zipPath)
  const entries = (await must(["unzip", "-Z1", zipPath])).trim().split("\n")
  check(entries.length > 0, "Plugin archive is empty")
  check(
    entries.every(
      (entry) =>
        !entry.startsWith("/") &&
        !entry.includes("\\") &&
        !entry.split("/").includes("..") &&
        entry.split("/")[0] === "kilo.jetbrains",
    ),
    "Unexpected plugin archive layout",
  )
  const rootJar = entries.find(
    (entry) =>
      entry.startsWith("kilo.jetbrains/lib/kilo.jetbrains-") &&
      entry.endsWith(".jar") &&
      !entry.includes("searchableOptions"),
  )
  check(rootJar, "Missing packaged plugin jar")
  const backendJar = "kilo.jetbrains/lib/modules/kilo.jetbrains.backend.jar"
  check(entries.includes(backendJar), "Missing backend module jar")
  const rootXml = await must([
    "bash",
    "-c",
    `unzip -p ${JSON.stringify(zipPath)} ${JSON.stringify(rootJar)} > /tmp/lab-root.jar && unzip -p /tmp/lab-root.jar META-INF/plugin.xml`,
  ])
  const pluginID = rootXml.match(/<id>([^<]+)<\/id>/)?.[1]
  const pluginVersion = rootXml.match(/<version>([^<]+)<\/version>/)?.[1]
  check(pluginID === "ai.kilocode.jetbrains", `Unexpected plugin id: ${pluginID}`)
  check(pluginVersion, "Missing plugin version")
  const backendList = await must([
    "bash",
    "-c",
    `unzip -p ${JSON.stringify(zipPath)} ${JSON.stringify(backendJar)} > /tmp/lab-backend.jar && unzip -Z1 /tmp/lab-backend.jar`,
  ])
  check(!backendList.split("\n").includes("kilo-cli.zip"), "Expected the unbundled pinned plugin package")
  const props = extractProperties(await must(["bash", "-c", `unzip -p /tmp/lab-backend.jar kilo.properties`]))
  check(props["cli.pinned"] === "true", "Refusing an unpinned Kilo plugin")
  const version = props["cli.version"]
  check(version, "Plugin does not declare a CLI version")
  const platform = `linux-${process.arch === "arm64" ? "arm64" : "x64"}`
  const checksums = extractProperties(
    await must(["bash", "-c", `unzip -p /tmp/lab-backend.jar kilo-cli-checksums.properties`]),
  )
  const expected = checksums[platform]?.replace(/^sha256:/, "")
  check(expected, `Plugin has no packaged checksum for ${platform}`)

  const archive = coreArchive ?? join(layout.downloads, `kilo-${platform}.tar.gz`)
  if (!coreArchive && !existsSync(archive)) {
    const url = `https://github.com/Kilo-Org/kilocode/releases/download/v${version}/kilo-${platform}.tar.gz`
    log(`Downloading Core ${version} from ${url}`)
    await must(["curl", "-fL", "--retry", "5", "--retry-delay", "2", "-o", archive, url], { timeout: 600_000 })
  }
  check(existsSync(archive), `Missing Core archive: ${archive}`)
  const archiveSha = await sha256(archive)
  check(archiveSha === expected, `Core archive checksum mismatch: ${archiveSha}`)
  const target = join(layout.system, "kilo/cli", version, platform)
  rmSync(target, { recursive: true, force: true })
  mkdirSync(join(target, "bin"), { recursive: true })
  await must(["tar", "-xzf", archive, "-C", join(target, "bin")])
  const binary = join(target, "bin/kilo")
  check(existsSync(binary), "Core archive did not contain bin/kilo")
  writeFileSync(join(target, ".complete"), `sha256:${archiveSha}\n`)
  const actualVersion = (await must([binary, "--version"], { cwd: target })).trim()
  check(actualVersion === version, `Unexpected Core version: ${actualVersion} (expected ${version})`)
  const binarySha = await sha256(binary)

  // Replace the packaged plugin and test-only lab plugin in the persistent IDE config.
  const targetPlugin = join(layout.plugins, "kilo.jetbrains")
  rmSync(targetPlugin, { recursive: true, force: true })
  await must(["unzip", "-q", zipPath, "-d", layout.plugins])
  writeFileSync(join(STATE, "kilo-plugin.sha256"), `${zipSha}\n`)

  const modules = join(targetPlugin, "lib/modules")
  const jars = (await must(["bash", "-c", `ls ${JSON.stringify(modules)}/*.jar`])).trim().split("\n").filter(Boolean)
  check(jars.length > 0, "Missing packaged module jars")
  const product = (await Bun.file(join(IDEA, "product-info.json")).json()) as {
    version: string
    buildNumber: string
    launch: { os?: string; bootClassPathJarNames?: string[] }[]
  }
  const launch = product.launch.find((entry) => (entry.os ?? "").toLowerCase().includes("linux")) ?? product.launch[0]
  const boot = (launch.bootClassPathJarNames ?? []).map((jar) => join(IDEA, "lib", jar))
  check(boot.length > 0, "Missing IDE boot classpath")
  const classes = join(STATE, "classes")
  rmSync(classes, { recursive: true, force: true })
  mkdirSync(join(classes, "META-INF"), { recursive: true })
  writeFileSync(join(classes, "META-INF/plugin.xml"), readFileSync(join(LAB, "plugin.xml")))
  const source = join(STATE, "HeadfulLab.kt")
  writeFileSync(source, readFileSync(join(LAB, "HeadfulLab.kt")))
  const compile = await exec(
    [
      join(IDEA, "jbr/bin/java"),
      `-Djava.io.tmpdir=${STATE}`,
      `-Duser.home=${layout.home}`,
      "-cp",
      join(IDEA, "plugins/Kotlin/kotlinc/lib/*"),
      "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
      "-no-stdlib",
      "-no-reflect",
      "-jvm-target",
      "21",
      "-cp",
      [...boot, ...jars].join(":"),
      "-d",
      classes,
      source,
    ],
    { cwd: STATE, env: baseEnv(layout.home), timeout: 180_000 },
  )
  if (compile.code !== 0) throw new Error(`Kotlin compiler exited ${compile.code}: ${compile.err}`)
  const policy = join(layout.plugins, "policy/lib")
  rmSync(join(layout.plugins, "policy"), { recursive: true, force: true })
  mkdirSync(policy, { recursive: true })
  await must(["bash", "-c", `cd ${JSON.stringify(classes)} && zip -qr ${JSON.stringify(join(policy, "policy.jar"))} .`])

  rmSync(join(layout.plugins, "mcp-steroid"), { recursive: true, force: true })
  check(existsSync(STEROID), "Missing MCP Steroid in image")
  await must(["cp", "-r", STEROID, join(layout.plugins, "mcp-steroid")])

  const uname = await must(["uname", "-sr"])
  const ideaShaFile = "/opt/idea.sha256"
  const ideaSha = existsSync(ideaShaFile) ? readFileSync(ideaShaFile, "utf8").trim() : ""
  const evidence = {
    pluginVersion,
    pluginZipSha: zipSha,
    cliVersion: version,
    platform,
    coreArchiveSha: archiveSha,
    coreBinarySha: binarySha,
    coreVersion: actualVersion,
    ideaVersion: product.version,
    ideaBuild: product.buildNumber,
    ideaSha,
    steroidVersion: "0.102.0",
    kernel: uname.trim(),
    arch: process.arch,
    installedAt: new Date().toISOString(),
  }
  writeFileSync(layout.evidence, JSON.stringify(evidence, null, 2) + "\n")
  log(`Installed Kilo ${pluginVersion} (Core ${version}, ${platform})`)
  log(`Plugin ZIP sha256: ${zipSha}`)
  log(`Core archive sha256: ${archiveSha}`)
  log(`Core binary sha256: ${binarySha}`)
  return evidence
}

function cleanIdeaLocks() {
  for (const lock of [join(STATE, "config/.lock"), join(STATE, "system/.lock"), join(STATE, "system/.pid")]) {
    rmSync(lock, { force: true })
  }
}

function requireEvidence() {
  const layout = prepareIdeaConfig()
  check(existsSync(layout.evidence), "Lab is not installed; run install --kilo-zip <plugin.zip> first")
  check(existsSync(join(layout.plugins, "kilo.jetbrains/lib")), "Kilo plugin is not installed")
  check(existsSync(join(layout.plugins, "policy/lib/policy.jar")), "Lab plugin is not compiled")
  return { layout, evidence: JSON.parse(readFileSync(layout.evidence, "utf8")) }
}

class Desktop {
  private children: { name: string; child: ReturnType<typeof Bun.spawn> }[] = []
  private stopping = false

  private spawn(name: string, cmd: string[], env: Record<string, string>, cwd = STATE) {
    const child = Bun.spawn(cmd, { env, cwd, stdout: "ignore", stderr: "ignore" })
    this.children.push({ name, child })
    return child
  }

  async start() {
    const layout = prepareState()
    rmSync(join(layout.run, "bus"), { force: true })
    const env = baseEnv(layout.home)
    this.spawn(
      "Xvnc",
      [
        "Xtigervnc",
        DISPLAY,
        "-geometry",
        SIZE,
        "-depth",
        "24",
        "-localhost",
        "yes",
        "-rfbport",
        String(VNC),
        "-SecurityTypes",
        "None",
        "-nolisten",
        "tcp",
        "-AlwaysShared",
        "-desktop",
        "Kilo Policy Lab",
      ],
      env,
    )
    const deadline = Date.now() + 20_000
    while (true) {
      const ready = await exec(["xdpyinfo", "-display", DISPLAY], { env }).then((result) => result.code === 0)
      if (ready) break
      check(Date.now() < deadline, "Virtual display did not start")
      await Bun.sleep(100)
    }
    this.spawn(
      "dbus",
      ["dbus-daemon", "--session", "--nofork", "--nopidfile", `--address=${env.DBUS_SESSION_BUS_ADDRESS}`],
      env,
    )
    this.spawn("openbox", ["openbox", "--sm-disable"], env)
    this.spawn("noVNC", ["websockify", "--web=/usr/share/novnc", String(WEB), `127.0.0.1:${VNC}`], env)
    await Bun.sleep(300)
  }

  env(home: string, extra: Record<string, string> = {}) {
    return { ...process.env, ...baseEnv(home), ...extra }
  }

  async stop() {
    if (this.stopping) return
    this.stopping = true
    for (const entry of [...this.children].reverse()) {
      if (entry.child.exitCode != null) continue
      entry.child.kill("SIGTERM")
      const timer = setTimeout(() => entry.child.kill("SIGKILL"), 5_000)
      await entry.child.exited.finally(() => clearTimeout(timer))
    }
  }
}

export function parse(argv: string[]) {
  const command = argv[0] ?? "help"
  const options: Record<string, string> = {}
  const rest: string[] = []
  const flags = new Set(["zsh"])
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--") {
      rest.push(...argv.slice(index + 1))
      break
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2)
      const next = argv[index + 1]
      if (!flags.has(key) && next && !next.startsWith("--")) {
        options[key] = next
        index += 1
      } else options[key] = "true"
    } else rest.push(arg)
  }
  return { command, options, rest }
}

async function desktopCommand(options: Record<string, string>) {
  const { layout } = requireEvidence()
  mkdirSync(layout.project, { recursive: true })
  const marker = join(layout.project, "hello.txt")
  if (!existsSync(marker)) writeFileSync(marker, "hello\n")
  const desktop = new Desktop()
  const halt = Promise.withResolvers<void>()
  const stop = () => halt.resolve()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    await desktop.start()
    log(`noVNC: http://localhost:${WEB}/vnc.html?autoconnect=true&resize=off`)
    log(
      "Complete any JetBrains first-run agreement or licence dialog in the browser. This state is kept in the volume.",
    )
    log("When the IntelliJ project window is open, stop this container and rerun the matrix.")
    cleanIdeaLocks()
    const ide = Bun.spawn([join(IDEA, "bin/idea"), layout.project], {
      env: desktop.env(layout.home),
      cwd: layout.project,
      stdout: "inherit",
      stderr: "inherit",
    })
    const timeout = Number(options.timeout ?? 0)
    const outcome = await Promise.race([
      halt.promise.then(() => "stop" as const),
      ide.exited.then(() => "ide" as const),
      ...(timeout > 0 ? [Bun.sleep(timeout * 1000).then(() => "timeout" as const)] : []),
    ])
    if (outcome !== "ide") {
      ide.kill("SIGTERM")
      await ide.exited.catch(() => 0)
    }
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    await desktop.stop()
  }
  return 0
}

async function matrixCommand(options: Record<string, string>, rest: string[]) {
  const driver = join(WORK, "packages/kilo-jetbrains/script/managed-policy/docker/matrix.ts")
  check(existsSync(driver), `Missing matrix driver at ${driver}; mount the repository at ${WORK}`)
  check(
    existsSync("/work/packages/kilo-vscode/tests/managed-policy-e2e/scenarios.ts"),
    "Mounted repository is incomplete",
  )
  if (options.list === "true") {
    const child = Bun.spawn(["bun", driver, ...(options.zsh ? ["--zsh"] : []), "--list", ...rest], {
      cwd: join(WORK, "packages/kilo-jetbrains"),
      stdout: "inherit",
      stderr: "inherit",
    })
    return await child.exited
  }
  const { layout, evidence } = requireEvidence()
  const desktop = new Desktop()
  const halt = Promise.withResolvers<void>()
  const stop = () => halt.resolve()
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    await desktop.start()
    log(`noVNC: http://localhost:${WEB}/vnc.html?autoconnect=true&resize=off`)
    const platform = `linux-${process.arch === "arm64" ? "arm64" : "x64"}`
    const binary = join(layout.system, "kilo/cli", evidence.cliVersion, platform, "bin/kilo")
    const child = Bun.spawn(["bun", driver, ...(options.zsh ? ["--zsh"] : []), ...rest], {
      env: desktop.env(layout.home, {
        KILO_LAB_PORT: String(PORT),
        KILO_LAB_STATE: STATE,
        KILO_LAB_WORK: WORK,
        KILO_LAB_IDEA: IDEA,
        KILO_LAB_BINARY: binary,
        KILO_LAB_EVIDENCE: layout.evidence,
        KILO_LAB_ARTIFACTS: options.artifacts ?? join(WORK, "packages/kilo-jetbrains/.artifacts"),
        KILO_LAB_MCP_PORT: String(MCP),
        KILO_LAB_VNC_PORT: String(WEB),
      }),
      cwd: join(WORK, "packages/kilo-jetbrains"),
      stdout: "inherit",
      stderr: "inherit",
    })
    const code = await Promise.race([child.exited, halt.promise.then(() => 130)])
    if (halt.promise && code === 130) child.kill("SIGTERM")
    return code ?? 1
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    await desktop.stop()
  }
}

async function main() {
  const { command, options, rest } = parse(process.argv.slice(2))
  if (command === "install") {
    const zip = options["kilo-zip"] ?? process.env.KILO_ZIP ?? "/input/kilo.zip"
    const archive = options["core-archive"] ?? process.env.KILO_CORE_ARCHIVE
    await installPlugin(zip, archive)
    return 0
  }
  if (command === "desktop") return desktopCommand(options)
  if (command === "matrix") return matrixCommand(options, rest)
  if (command === "evidence") {
    const { evidence } = requireEvidence()
    console.log(JSON.stringify(evidence, null, 2))
    return 0
  }
  console.log(
    [
      "Usage: lab.ts <command> [options]",
      "",
      "Commands:",
      "  install --kilo-zip <plugin.zip> [--core-archive <core.tar.gz>]  Install/verify plugin, lab plugin and Core cache",
      "  desktop [--timeout <seconds>]                                   Start VNC/noVNC + persistent IDE for first-run setup",
      "  matrix [--zsh] [--artifacts <dir>] [-- <scenario args>]         Run the managed-policy matrix headful",
      "  evidence                                                        Print installed version and digest evidence",
    ].join("\n"),
  )
  return command === "help" ? 0 : 2
}

if (import.meta.main) {
  main()
    .then((code) => {
      process.exit(code)
    })
    .catch((err) => {
      console.error(`[kilo-policy-lab] ${err instanceof Error ? err.message : String(err)}`)
      process.exit(1)
    })
}

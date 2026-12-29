#!/usr/bin/env bun
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import {
  consentAction,
  consentPaths,
  consentStatePresent,
  consentStatus,
  consentStep,
  createConsentMarker,
  FALLBACK_TIMEOUT,
  firstRunWindow,
  parseAgreementVersion,
  parseUsageConsentVersion,
  projectWindow,
  readIdeaIdentity,
  seedConsent,
  writeConsentMarker,
  type IdeaIdentity,
} from "./consent"
import { VNC_CONTAINER_PORT, vncBindHost, vncHostPort, vncUrl } from "./vnc"
import {
  createLabPackage,
  isPackageVersion,
  LAB_MANIFEST,
  PackageError,
  packageFileNames,
  readLabPackageFile,
  targetForArch,
  verifyDriverClasspath,
  verifyEvidence,
  verifyInstalledPackage,
  verifyPackageArch,
  verifyPackageFiles,
  verifyPluginContent,
  type LabPackageManifest,
  type LabPackageJar,
} from "./package"

const STATE = process.env.KILO_LAB_STATE ?? "/state"
const IDEA = "/opt/idea"
const CONSENT_JAR = "/opt/idea/lib/intellij.platform.ide.impl.jar"
const STEROID = "/opt/mcp-steroid"
const LAB = "/lab"
const WORK = "/work"
const DISPLAY = ":99"
const VNC = 5999
const WEB = VNC_CONTAINER_PORT
const MCP = 6315
const PORT = 6335
const SIZE = "1440x900"
const POSIX = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

const log = (message: string) => console.log(`[kilo-policy-lab] ${message}`)
export class UsageError extends PackageError {
  constructor(message: string) {
    super(message)
    this.name = "UsageError"
  }
}
const check = (condition: unknown, message: string): asserts condition => {
  if (!condition) throw new Error(message)
}
const requirePackage = (condition: unknown, message: string): asserts condition => {
  if (!condition) throw new PackageError(message)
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

async function bytes(cmd: string[], options: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
  const child = Bun.spawn(cmd, {
    cwd: options.cwd ?? STATE,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeout ?? 120_000,
  })
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
  ])
  check(code === 0, `${cmd[0]} exited ${code}: ${err.trim().slice(0, 600)}`)
  return new Uint8Array(out)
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
    consent: join(STATE, "consent.json"),
    shots: join(STATE, "consent"),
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

type PluginArchive = {
  zipSha: string
  entries: string[]
  rootJar: string
  backendJar: string
  pluginVersion: string
  version: string
  platform: string
  expected: string
  driverClasspath: LabPackageJar[]
  checksums: Record<string, string>
}

async function inspectPluginArchive(zipPath: string): Promise<PluginArchive> {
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
  const frontendJar = "kilo.jetbrains/lib/modules/kilo.jetbrains.frontend.jar"
  check(entries.includes(frontendJar), "Missing frontend module jar")
  const rootTmp = join(tmpdir(), `kilo-lab-root-${process.pid}.jar`)
  const backendTmp = join(tmpdir(), `kilo-lab-backend-${process.pid}.jar`)
  try {
    writeFileSync(rootTmp, await bytes(["unzip", "-p", zipPath, rootJar!]))
    const rootXml = await must(["unzip", "-p", rootTmp, "META-INF/plugin.xml"])
    const pluginID = rootXml.match(/<id>([^<]+)<\/id>/)?.[1]
    const pluginVersion = rootXml.match(/<version>([^<]+)<\/version>/)?.[1]
    check(pluginID === "ai.kilocode.jetbrains", `Unexpected plugin id: ${pluginID}`)
    requirePackage(pluginVersion && isPackageVersion(pluginVersion), `Invalid plugin version: ${pluginVersion}`)
    writeFileSync(backendTmp, await bytes(["unzip", "-p", zipPath, backendJar]))
    const backendList = await must(["unzip", "-Z1", backendTmp])
    check(!backendList.split("\n").includes("kilo-cli.zip"), "Expected the unbundled pinned plugin package")
    const props = extractProperties(await must(["unzip", "-p", backendTmp, "kilo.properties"]))
    check(props["cli.pinned"] === "true", "Refusing an unpinned Kilo plugin")
    const version = props["cli.version"]
    requirePackage(version && isPackageVersion(version), `Invalid plugin CLI version: ${version}`)
    const platform = targetForArch(process.arch).target
    const checksums = extractProperties(await must(["unzip", "-p", backendTmp, "kilo-cli-checksums.properties"]))
    const expected = checksums[platform]?.replace(/^sha256:/, "")
    check(expected, `Plugin has no packaged checksum for ${platform}`)
    const jarEntries = [
      rootJar!,
      ...entries.filter((entry) => entry.startsWith("kilo.jetbrains/lib/modules/") && entry.endsWith(".jar")),
    ].sort()
    const driverClasspath: LabPackageJar[] = []
    for (const entry of jarEntries) {
      driverClasspath.push({ path: entry, sha256: sha256BytesFrom(await bytes(["unzip", "-p", zipPath, entry])) })
    }
    return {
      zipSha,
      entries,
      rootJar: rootJar!,
      backendJar,
      pluginVersion: pluginVersion!,
      version,
      platform,
      expected,
      driverClasspath,
      checksums,
    }
  } finally {
    rmSync(rootTmp, { force: true })
    rmSync(backendTmp, { force: true })
  }
}

function sha256BytesFrom(data: Uint8Array) {
  const hash = new Bun.CryptoHasher("sha256")
  hash.update(data)
  return hash.digest("hex")
}

async function acquireCore(version: string, platform: string, expected: string, coreArchive?: string, downloads?: string) {
  const dir = downloads ?? join(STATE, "downloads")
  mkdirSync(dir, { recursive: true })
  const archive = coreArchive ?? join(dir, `kilo-${version}-${platform}.tar.gz`)
  if (coreArchive) {
    check(existsSync(archive), `Missing Core archive: ${archive}`)
  } else {
    if (existsSync(archive) && (await sha256(archive)) !== expected) {
      log(`Discarding cached Core archive with unexpected checksum: ${archive}`)
      rmSync(archive, { force: true })
    }
    if (!existsSync(archive)) {
      const part = `${archive}.part`
      rmSync(part, { force: true })
      const url = `https://github.com/Kilo-Org/kilocode/releases/download/v${version}/kilo-${platform}.tar.gz`
      log(`Downloading Core ${version} from ${url}`)
      try {
        await must(["curl", "-fL", "--retry", "5", "--retry-delay", "2", "-o", part, url], { timeout: 600_000 })
        const downloaded = await sha256(part)
        check(downloaded === expected, `Core archive checksum mismatch: ${downloaded}`)
        renameSync(part, archive)
      } catch (err) {
        rmSync(part, { force: true })
        throw err
      }
    }
  }
  const archiveSha = await sha256(archive)
  check(archiveSha === expected, `Core archive checksum mismatch: ${archiveSha}`)
  return { archive, archiveSha }
}

async function installPlugin(zipPath: string, coreArchive?: string, manifest?: LabPackageManifest) {
  const layout = prepareIdeaConfig()
  if (manifest) {
    verifyPackageArch(manifest, process.arch)
    requirePackage(
      manifest.plugin.sha256 === (await sha256(zipPath)),
      "Plugin ZIP checksum does not match the supplied package",
    )
    requirePackage(
      manifest.cli.sha256 === (await sha256(coreArchive!)),
      "CLI distribution checksum does not match the supplied package",
    )
  }
  let inspected: PluginArchive
  try {
    inspected = await inspectPluginArchive(zipPath)
  } catch (err) {
    if (manifest && !(err instanceof PackageError)) {
      throw new PackageError(err instanceof Error ? err.message : String(err))
    }
    throw err
  }
  const { zipSha, version, platform, expected, pluginVersion } = inspected
  if (manifest) {
    requirePackage(
      pluginVersion === manifest.plugin.version,
      `Plugin version ${pluginVersion} does not match ${manifest.plugin.version}`,
    )
    requirePackage(version === manifest.cli.version, `CLI version ${version} does not match ${manifest.cli.version}`)
    requirePackage(expected === manifest.cli.sha256, "Plugin CLI checksums do not match the supplied CLI distribution")
    verifyDriverClasspath(manifest, inspected.driverClasspath)
  }
  const { archive, archiveSha } = await acquireCore(version, platform, expected, coreArchive)
  const cliRoot = resolve(layout.system, "kilo/cli")
  const target = resolve(cliRoot, version, platform)
  check(
    target === join(cliRoot, version, platform) && target.startsWith(cliRoot + "/"),
    `Core cache target escapes state: ${target}`,
  )
  rmSync(target, { recursive: true, force: true })
  mkdirSync(join(target, "bin"), { recursive: true })
  await must(["tar", "-xzf", archive, "-C", join(target, "bin")])
  const binary = join(target, "bin/kilo")
  check(existsSync(binary), "Core archive did not contain bin/kilo")
  writeFileSync(join(target, ".complete"), `sha256:${archiveSha}\n`)
  const actualVersion = (await must([binary, "--version"], { cwd: target })).trim()
  check(actualVersion === version, `Unexpected Core version: ${actualVersion} (expected ${version})`)
  const binarySha = await sha256(binary)
  if (manifest) {
    requirePackage(
      binarySha === manifest.cli.binarySha256,
      `Installed CLI binary checksum ${binarySha} does not match ${manifest.cli.binarySha256}`,
    )
  }

  // Replace the packaged plugin and test-only lab plugin in the persistent IDE config.
  const targetPlugin = join(layout.plugins, "kilo.jetbrains")
  rmSync(targetPlugin, { recursive: true, force: true })
  await must(["unzip", "-q", zipPath, "-d", layout.plugins])
  writeFileSync(join(STATE, "kilo-plugin.sha256"), `${zipSha}\n`)
  const driverClasspath = manifest
    ? await verifyPluginContent(manifest, targetPlugin)
    : Object.fromEntries(inspected.driverClasspath.map((entry) => [entry.path, entry.sha256]))

  const modules = join(targetPlugin, "lib/modules")
  const jars = readdirSync(modules)
    .filter((name) => name.endsWith(".jar"))
    .sort()
    .map((name) => join(modules, name))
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
  await must(["zip", "-qr", join(policy, "policy.jar"), "."], { cwd: classes })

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
    driverClasspath,
    ideaVersion: product.version,
    ideaBuild: product.buildNumber,
    ideaSha,
    steroidVersion: "0.102.0",
    kernel: uname.trim(),
    arch: process.arch,
    installedAt: new Date().toISOString(),
  }
  writeFileSync(layout.evidence, JSON.stringify(evidence, null, 2) + "\n")
  if (manifest) {
    await verifyInstalledPackage(manifest, {
      pluginRoot: targetPlugin,
      cliBinary: binary,
      evidence,
      pluginMarker: join(STATE, "kilo-plugin.sha256"),
    })
  }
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

async function loadStrictPackage(manifestPath: string) {
  const manifest = readLabPackageFile(manifestPath)
  verifyPackageArch(manifest, process.arch)
  const files = await verifyPackageFiles(manifest, dirname(manifestPath))
  return { manifest, ...files }
}

async function verifyStrictPackage(manifestPath: string) {
  const layout = prepareIdeaConfig()
  if (!existsSync(layout.evidence)) throw new UsageError("Lab is not installed; run install --package <manifest> first")
  if (!existsSync(join(layout.plugins, "policy/lib/policy.jar"))) throw new UsageError("Lab plugin is not compiled")
  const { manifest } = await loadStrictPackage(manifestPath)
  const target = targetForArch(process.arch).target
  const cliRoot = resolve(layout.system, "kilo/cli")
  const cliTarget = resolve(cliRoot, manifest.cli.version, target)
  if (!(cliTarget === join(cliRoot, manifest.cli.version, target) && cliTarget.startsWith(cliRoot + "/"))) {
    throw new UsageError(`Core cache target escapes state: ${cliTarget}`)
  }
  const binary = join(cliTarget, "bin/kilo")
  let evidence: unknown
  try {
    evidence = JSON.parse(readFileSync(layout.evidence, "utf8"))
  } catch (err) {
    throw new UsageError(`Installed evidence is unreadable: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    verifyEvidence(manifest, evidence)
  } catch (err) {
    if (err instanceof PackageError) throw new UsageError(err.message)
    throw err
  }
  const complete = join(cliTarget, ".complete")
  if (!existsSync(complete) || readFileSync(complete, "utf8").trim() !== `sha256:${manifest.cli.sha256}`) {
    throw new UsageError("Stale install evidence: CLI completion marker does not match the supplied package")
  }
  try {
    await verifyInstalledPackage(manifest, {
      pluginRoot: join(layout.plugins, "kilo.jetbrains"),
      cliBinary: binary,
      evidence,
      pluginMarker: join(STATE, "kilo-plugin.sha256"),
    })
  } catch (err) {
    if (err instanceof PackageError) throw new UsageError(err.message)
    throw err
  }
  return { layout, manifest, evidence }
}

async function packageCommand(options: Record<string, string>) {
  const zipPath = options["kilo-zip"] ?? process.env.KILO_ZIP ?? "/input/kilo.zip"
  const coreInput = options["core-archive"] ?? process.env.KILO_CORE_ARCHIVE
  const out = resolve(options.out ?? "/output")
  mkdirSync(out, { recursive: true })
  let inspected: PluginArchive
  try {
    inspected = await inspectPluginArchive(zipPath)
  } catch (err) {
    if (err instanceof PackageError) throw err
    throw new PackageError(err instanceof Error ? err.message : String(err))
  }
  const target = targetForArch(process.arch)
  requirePackage(
    inspected.platform === target.target,
    `Plugin target ${inspected.platform} does not match host ${target.target}`,
  )
  const names = packageFileNames(inspected.pluginVersion, inspected.version, target.target)
  const { archive } = await acquireCore(inspected.version, inspected.platform, inspected.expected, coreInput)
  const tmp = join(STATE, "package-cli")
  rmSync(tmp, { recursive: true, force: true })
  mkdirSync(join(tmp, "bin"), { recursive: true })
  try {
    await must(["tar", "-xzf", archive, "-C", join(tmp, "bin")])
    const binary = join(tmp, "bin/kilo")
    requirePackage(existsSync(binary), "Core archive did not contain bin/kilo")
    const actualVersion = (await must([binary, "--version"], { cwd: tmp })).trim()
    requirePackage(
      actualVersion === inspected.version,
      `Unexpected Core version: ${actualVersion} (expected ${inspected.version})`,
    )
    const binarySha = await sha256(binary)
    const pluginOut = join(out, names.plugin)
    const cliOut = join(out, names.cli)
    copyFileSync(zipPath, pluginOut)
    copyFileSync(archive, cliOut)
    const pluginSha = await sha256(pluginOut)
    const cliSha = await sha256(cliOut)
    check(pluginSha === inspected.zipSha, `Exported plugin ZIP checksum changed: ${pluginSha}`)
    check(cliSha === inspected.expected, `Exported CLI distribution checksum changed: ${cliSha}`)
    const manifest = createLabPackage({
      target: target.target,
      plugin: { file: names.plugin, version: inspected.pluginVersion, sha256: pluginSha },
      cli: { file: names.cli, version: inspected.version, sha256: cliSha, binarySha256: binarySha },
      driver: { classpath: inspected.driverClasspath },
    })
    writeFileSync(join(out, LAB_MANIFEST), JSON.stringify(manifest, null, 2) + "\n")
    log(`Exported package ${manifest.plugin.file} + ${manifest.cli.file} (${manifest.target})`)
    log(`Package manifest: ${join(out, LAB_MANIFEST)}`)
    log(`Driver classpath entries: ${manifest.driver.classpath.length}`)
    return 0
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

async function verifyCommand(options: Record<string, string>) {
  if (!options.package) throw new UsageError("verify requires --package <manifest>")
  await verifyStrictPackage(options.package)
  log(`Verified installed package against ${options.package}`)
  return 0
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
    this.spawn("noVNC", ["websockify", "--web=/usr/share/novnc", `${vncBindHost()}:${WEB}`, `127.0.0.1:${VNC}`], env)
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

const commandOptions: Record<string, { values: string[]; flags: string[] }> = {
  install: { values: ["kilo-zip", "core-archive", "package"], flags: [] },
  package: { values: ["kilo-zip", "core-archive", "out"], flags: [] },
  verify: { values: ["package"], flags: [] },
  consent: { values: ["timeout", "license-file", "package"], flags: ["auto", "accept-consent"] },
  desktop: { values: ["timeout", "package"], flags: [] },
  matrix: { values: ["artifacts", "timeout", "license-file", "package"], flags: ["zsh", "list", "accept-consent"] },
  evidence: { values: ["package"], flags: [] },
  help: { values: [], flags: [] },
}

export function parse(argv: string[]) {
  const command = argv[0] ?? "help"
  const schema = commandOptions[command]
  const options: Record<string, string> = {}
  const rest: string[] = []
  if (!schema) return { command, options, rest: argv.slice(1) }
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === "--") {
      rest.push(...argv.slice(index + 1))
      break
    }
    if (!arg.startsWith("--")) {
      rest.push(arg)
      continue
    }
    const key = arg.slice(2)
    if (schema.flags.includes(key)) {
      options[key] = "true"
      continue
    }
    if (!schema.values.includes(key)) throw new UsageError(`Unknown option --${key} for ${command}`)
    const value = argv[index + 1]
    if (!value || value.startsWith("--")) throw new UsageError(`Missing value for --${key}`)
    if (key === "timeout" && (!/^\d+$/.test(value) || Number(value) <= 0)) {
      throw new UsageError(`Invalid --timeout value: ${value}`)
    }
    options[key] = value
    index += 1
  }
  return { command, options, rest }
}

async function readConsentMetadata() {
  const agreement = await must(["unzip", "-p", CONSENT_JAR, "eua.html"])
  const consents = await must(["unzip", "-p", CONSENT_JAR, "consents.json"])
  return { agreementVersion: parseAgreementVersion(agreement), consentVersion: parseUsageConsentVersion(consents) }
}

export function consentTimeout(options: Record<string, string>) {
  const raw = options.timeout ?? process.env.KILO_LAB_VNC_FALLBACK_TIMEOUT
  const value = raw ? Number(raw) : FALLBACK_TIMEOUT
  if (!Number.isInteger(value) || value <= 0) throw new UsageError(`Invalid VNC fallback timeout: ${raw}`)
  return value
}

export function licenseSupplied(options: Record<string, string>) {
  const raw = options["license-file"] ?? process.env.KILO_LAB_LICENSE_FILE
  if (!raw) return false
  const path = resolve(raw)
  if (!existsSync(path)) throw new UsageError("Supplied license file does not exist")
  if (!statSync(path).isFile()) throw new UsageError("Supplied license file must be a regular file")
  return true
}

async function listWindows(env: Record<string, string>) {
  const result = await exec(["wmctrl", "-l"], { env, timeout: 5_000 })
  if (result.code !== 0) return []
  return result.out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^\S+\s+\S+\s+\S+\s+(.*)$/.exec(line)
      return match ? match[1]! : line
    })
}

async function capture(env: Record<string, string>, path: string) {
  await must(["scrot", "-o", path], { env, timeout: 10_000 })
}

async function tryCapture(env: Record<string, string>, path: string, label = "screenshot") {
  try {
    await capture(env, path)
    return true
  } catch (err) {
    log(`Could not capture ${label}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

async function stopIde(child: ReturnType<typeof Bun.spawn> | undefined) {
  if (!child || child.exitCode != null || child.signalCode != null) return
  child.kill("SIGTERM")
  const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(8_000).then(() => false)])
  if (exited) return
  child.kill("SIGKILL")
  await child.exited.catch(() => 0)
}

async function holdVnc(env: Record<string, string>, seconds: number, stopped: () => boolean) {
  log(`Keeping noVNC available for ${seconds}s for inspection/fallback`)
  const end = Date.now() + seconds * 1000
  let last = ""
  while (Date.now() < end && !stopped()) {
    const titles = await listWindows(env)
    const key = titles.join(" | ")
    if (key !== last) {
      last = key
      log(`windows: ${key || "none"}`)
    }
    await Bun.sleep(Math.min(1_000, Math.max(0, end - Date.now())))
  }
}

type ConsentRun = {
  layout: ReturnType<typeof paths>
  idea: IdeaIdentity
  auto: boolean
  timeout: number
  source: "consent" | "matrix"
  license: boolean
  artifacts?: string
  reason?: string
  onBlocked?: (reason: string) => void
}

async function recordBlocked(
  input: ConsentRun,
  layout: ReturnType<typeof paths>,
  env: Record<string, string>,
  shots: string[],
  reason: string,
  ide: ReturnType<typeof Bun.spawn> | undefined,
) {
  const path = join(layout.shots, "first-run.png")
  if (!shots.includes(path)) {
    rmSync(path, { force: true })
    if (await tryCapture(env, path)) {
      shots.push(path)
      log(`screenshot: ${path}`)
    }
  }
  log(`consent blocked: ${reason}`)
  input.onBlocked?.(reason)
  log(`noVNC: ${vncUrl(vncHostPort())}`)
  if (input.source === "matrix" && input.artifacts) {
    mkdirSync(input.artifacts, { recursive: true })
    const artifactShot = join(input.artifacts, "first-run.png")
    rmSync(artifactShot, { force: true })
    if (await tryCapture(env, artifactShot, "artifact screenshot")) log(`screenshot: ${artifactShot}`)
  }
  log("Complete the dialog through noVNC or rerun with explicit --accept-consent / consent --auto.")
  const titles = await listWindows(env)
  log(`windows: ${titles.join(" | ") || "none"}`)
  if (!ide || ide.exitCode != null || ide.signalCode != null) {
    log("IDE is not running; inspect the noVNC desktop or container logs")
  }
}

async function runConsent(input: ConsentRun) {
  const { layout, auto, timeout } = input
  mkdirSync(layout.shots, { recursive: true })
  mkdirSync(layout.project, { recursive: true })
  const marker = join(layout.project, "hello.txt")
  if (!existsSync(marker)) writeFileSync(marker, "hello\n")
  const desktop = new Desktop()
  const halt = Promise.withResolvers<void>()
  let halted = false
  const stop = () => {
    halted = true
    halt.resolve()
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  let ide: ReturnType<typeof Bun.spawn> | undefined
  try {
    const seeds = auto ? await readConsentMetadata() : undefined
    if (seeds) {
      seedConsent(layout.home, layout.config, {
        ...seeds,
        build: input.idea.build,
        timestamp: Date.now(),
      })
      log(`Seeded User Agreement ${seeds.agreementVersion} and usage-data consent ${seeds.consentVersion}`)
      log(`Consent state: ${consentPaths(layout.home).options}`)
    }
    await desktop.start()
    const env = desktop.env(layout.home)
    log(`noVNC: ${vncUrl(vncHostPort())}`)
    if (input.license) log("Using explicitly supplied read-only license file; it is not copied or reported")
    cleanIdeaLocks()
    ide = Bun.spawn([join(IDEA, "bin/idea"), layout.project], {
      env,
      cwd: layout.project,
      stdout: "ignore",
      stderr: "ignore",
    })
    const deadline = Date.now() + 180_000
    const shots: string[] = []
    let last = ""
    let lastStatus = Date.now()
    let step = 0
    while (Date.now() < deadline && !halted) {
      if (ide.exitCode != null || ide.signalCode != null) {
        const exitShot = join(layout.shots, "ide-exit.png")
        if (await tryCapture(env, exitShot, "exit screenshot")) log(`screenshot: ${exitShot}`)
        throw new Error(`IntelliJ exited before opening the project (code=${ide.exitCode ?? ide.signalCode})`)
      }
      const titles = await listWindows(env)
      const key = titles.join(" | ")
      const hit = firstRunWindow(titles)
      const open = projectWindow(titles, layout.project)
      if (key !== last && titles.length > 0) {
        last = key
        log(`windows: ${key}`)
        const path = join(layout.shots, hit ? "first-run.png" : open ? "project.png" : `window-${step}.png`)
        step += 1
        if (await tryCapture(env, path)) {
          if (!shots.includes(path)) shots.push(path)
          log(`screenshot: ${path}`)
        }
      }
      const next = consentStep({ auto, hit, project: open, reason: input.reason })
      if (next.step === "block") {
        await recordBlocked(input, layout, env, shots, next.reason, ide)
        await holdVnc(env, timeout, () => halted)
        return halted ? 130 : 3
      }
      if (next.step === "ready") {
        check(seeds, "Consent metadata is missing")
        const path = join(layout.shots, "project.png")
        if (!shots.includes(path) && (await tryCapture(env, path))) {
          shots.push(path)
          log(`screenshot: ${path}`)
        }
        check(shots.length > 0, "Consent marker requires at least one evidence screenshot")
        const consent = createConsentMarker({
          idea: input.idea,
          agreementVersion: seeds.agreementVersion,
          consentVersion: seeds.consentVersion,
          screenshots: shots,
        })
        writeConsentMarker(layout.consent, consent)
        log(`Usable project state reached: ${next.project}`)
        log(`Consent marker: ${layout.consent}`)
        log(`Consent decisions: ${consent.decisions.map((entry) => entry.action).join(", ")}`)
        return 0
      }
      if (Date.now() - lastStatus > 5_000) {
        lastStatus = Date.now()
        log(`status: waiting for project window${titles.length ? ` (windows: ${titles.join(" | ")})` : ""}`)
      }
      await Bun.sleep(500)
    }
    if (halted) return 130
    const titles = await listWindows(env)
    await recordBlocked(
      input,
      layout,
      env,
      shots,
      `Usable project window did not appear within 180s (windows: ${titles.join(" | ") || "none"})`,
      ide,
    )
    await holdVnc(env, timeout, () => halted)
    return halted ? 130 : 3
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    await stopIde(ide)
    await desktop.stop()
  }
}

async function consentCommand(options: Record<string, string>) {
  if (options.package) await verifyStrictPackage(options.package)
  const { layout } = requireEvidence()
  const idea = readIdeaIdentity()
  const timeout = consentTimeout(options)
  const license = licenseSupplied(options)
  const auto = options.auto === "true" || options["accept-consent"] === "true"
  const status = consentStatus(layout.consent, idea)
  const plan = consentAction({
    status,
    state: consentStatePresent(layout.home, layout.config, idea.build),
    auto,
  })
  if (plan.action === "reuse") {
    log(`Consent valid for IDEA ${idea.version} (${idea.build}); reusing ${layout.consent}`)
    return 0
  }
  if (plan.action === "block") {
    log(plan.reason === "Consent state files are missing" ? plan.reason : `Consent required: ${plan.reason}`)
    log("Run lab.ts consent --auto (or matrix --accept-consent) for an explicit allowlisted acceptance.")
    return 3
  }
  return runConsent({ layout, idea, auto: true, timeout, source: "consent", license })
}

async function desktopCommand(options: Record<string, string>) {
  if (options.package) await verifyStrictPackage(options.package)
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
    log(`noVNC: ${vncUrl(vncHostPort())}`)
    log(
      "Complete any JetBrains first-run agreement or licence dialog in the browser. This state is kept in the volume.",
    )
    log("When the IntelliJ project window is open, stop this container and rerun the matrix.")
    log(
      "Manual desktop does not write /state/consent.json; run consent --auto or matrix --accept-consent to record the allowlisted marker.",
    )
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
      const stopped = await Promise.race([ide.exited.then(() => true), Bun.sleep(8_000).then(() => false)])
      if (!stopped) {
        ide.kill("SIGKILL")
        await ide.exited.catch(() => 0)
      }
    }
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    await desktop.stop()
  }
  return 0
}

async function writeMatrixReport(input: {
  driver: string
  zsh: boolean
  rest: string[]
  artifacts: string
  evidence: string
  blocked?: string
  failed?: string
}) {
  const child = Bun.spawn(["bun", input.driver, ...(input.zsh ? ["--zsh"] : []), ...input.rest], {
    env: {
      ...process.env,
      KILO_LAB_STATE: STATE,
      KILO_LAB_WORK: WORK,
      KILO_LAB_IDEA: IDEA,
      KILO_LAB_EVIDENCE: input.evidence,
      KILO_LAB_ARTIFACTS: input.artifacts,
      ...(input.blocked !== undefined
        ? {
            KILO_LAB_BLOCKED_DETAIL: input.blocked,
            KILO_LAB_BLOCKED_SCREENSHOT: join(input.artifacts, "first-run.png"),
          }
        : {}),
      ...(input.failed !== undefined ? { KILO_LAB_FAILED_DETAIL: input.failed } : {}),
    },
    cwd: join(WORK, "packages/kilo-jetbrains"),
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await child.exited
  if (code !== 0) log(`Could not write matrix report (driver exited ${code})`)
}

async function matrixCommand(options: Record<string, string>, rest: string[]) {
  const driver = join(WORK, "packages/kilo-jetbrains/script/managed-policy/docker/matrix.ts")
  check(existsSync(driver), `Missing matrix driver at ${driver}; mount the repository at ${WORK}`)
  check(existsSync("/work/packages/kilo-e2e/src/managed-policy/scenarios.ts"), "Mounted repository is incomplete")
  if (options.list === "true") {
    const child = Bun.spawn(["bun", driver, ...(options.zsh ? ["--zsh"] : []), "--list", ...rest], {
      cwd: join(WORK, "packages/kilo-jetbrains"),
      stdout: "inherit",
      stderr: "inherit",
    })
    return await child.exited
  }
  if (options.package) await verifyStrictPackage(options.package)
  const { layout, evidence } = requireEvidence()
  const artifacts = options.artifacts ?? join(WORK, "packages/kilo-jetbrains/.artifacts")
  const zsh = options.zsh === "true"
  try {
    const idea = readIdeaIdentity()
    const timeout = consentTimeout(options)
    const license = licenseSupplied(options)
    const auto = options["accept-consent"] === "true"
    const status = consentStatus(layout.consent, idea)
    const plan = consentAction({
      status,
      state: consentStatePresent(layout.home, layout.config, idea.build),
      auto,
    })
    let blockedReason =
      plan.action === "block" ? plan.reason : status.valid ? "Consent state files are missing" : status.reason
    if (plan.action !== "reuse") {
      log(
        plan.action === "accept"
          ? status.valid
            ? "Consent state files are missing"
            : `Consent required: ${status.reason}`
          : `Consent required: ${plan.reason}`,
      )
      const code = await runConsent({
        layout,
        idea,
        auto: plan.action === "accept",
        timeout,
        source: "matrix",
        license,
        artifacts,
        reason: plan.action === "block" ? plan.reason : undefined,
        onBlocked: (reason) => {
          blockedReason = reason
        },
      })
      if (code !== 0) {
        if (code === 3) {
          await writeMatrixReport({
            driver,
            zsh,
            rest,
            artifacts,
            evidence: layout.evidence,
            blocked: blockedReason,
          })
        }
        return code
      }
    }
    if (plan.action === "reuse" && auto)
      log(`Reusing consent marker for IDEA ${idea.version} (${idea.build}): ${layout.consent}`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await writeMatrixReport({
      driver,
      zsh,
      rest,
      artifacts,
      evidence: layout.evidence,
      failed: message || "Matrix setup failed",
    })
    throw err
  }
  const desktop = new Desktop()
  const halt = Promise.withResolvers<void>()
  let halted = false
  const stop = () => {
    halted = true
    halt.resolve()
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  let child: ReturnType<typeof Bun.spawn> | undefined
  const releaseLock = () => {
    const lock = join(artifacts, "policy-headful.lock")
    if (!child || !existsSync(lock)) return
    let owner = ""
    try {
      owner = readFileSync(lock, "utf8").trim()
    } catch (err) {
      log(`Could not read lock owner: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    if (owner !== String(child.pid)) {
      log(`Keeping lock owned by ${owner || "unknown"} (driver pid ${child.pid})`)
      return
    }
    rmSync(lock, { force: true })
  }
  try {
    await desktop.start()
    log(`noVNC: ${vncUrl(vncHostPort())}`)
    const platform = `linux-${process.arch === "arm64" ? "arm64" : "x64"}`
    const binary = join(layout.system, "kilo/cli", evidence.cliVersion, platform, "bin/kilo")
    child = Bun.spawn(["bun", driver, ...(options.zsh ? ["--zsh"] : []), ...rest], {
      env: desktop.env(layout.home, {
        KILO_LAB_PORT: String(PORT),
        KILO_LAB_STATE: STATE,
        KILO_LAB_WORK: WORK,
        KILO_LAB_IDEA: IDEA,
        KILO_LAB_BINARY: binary,
        KILO_LAB_EVIDENCE: layout.evidence,
        KILO_LAB_ARTIFACTS: artifacts,
        KILO_LAB_MCP_PORT: String(MCP),
        KILO_LAB_VNC_PORT: String(WEB),
        KILO_LAB_VNC_HOST_PORT: String(vncHostPort()),
      }),
      cwd: join(WORK, "packages/kilo-jetbrains"),
      stdout: "inherit",
      stderr: "inherit",
    })
    const code = await Promise.race([child.exited, halt.promise.then(() => 130 as const)])
    if (halted || code === 130) {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill("SIGTERM")
        const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(8_000).then(() => false)])
        if (!exited) {
          child.kill("SIGKILL")
          await child.exited.catch(() => 0)
        }
      }
      releaseLock()
      return 130
    }
    if (code === 3) {
      const env = desktop.env(layout.home)
      const shot = join(layout.shots, "first-run.png")
      mkdirSync(layout.shots, { recursive: true })
      await capture(env, shot).catch((err) => {
        log(`Could not capture consent screenshot: ${err instanceof Error ? err.message : String(err)}`)
      })
      log(`JetBrains consent required (exit 3). Screenshot: ${shot}`)
      log(`noVNC: ${vncUrl(vncHostPort())}`)
      await holdVnc(env, timeout, () => halted)
      return halted ? 130 : 3
    }
    return code ?? 1
  } finally {
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
    if (child && child.exitCode == null && child.signalCode == null) {
      child.kill("SIGTERM")
      const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(8_000).then(() => false)])
      if (!exited) {
        child.kill("SIGKILL")
        await child.exited.catch(() => 0)
      }
    }
    if (halted) releaseLock()
    await desktop.stop()
  }
}

async function main() {
  const { command, options, rest } = parse(process.argv.slice(2))
  if (command === "install") {
    if (options.package) {
      const { manifest, plugin, cli } = await loadStrictPackage(options.package)
      await installPlugin(plugin, cli, manifest)
      return 0
    }
    const zip = options["kilo-zip"] ?? process.env.KILO_ZIP ?? "/input/kilo.zip"
    const archive = options["core-archive"] ?? process.env.KILO_CORE_ARCHIVE
    await installPlugin(zip, archive)
    return 0
  }
  if (command === "package") return packageCommand(options)
  if (command === "verify") return verifyCommand(options)
  if (command === "consent") return consentCommand(options)
  if (command === "desktop") return desktopCommand(options)
  if (command === "matrix") return matrixCommand(options, rest)
  if (command === "evidence") {
    if (options.package) await verifyStrictPackage(options.package)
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
      "  install --package <manifest>                                    Install from an exported package manifest",
      "  package --kilo-zip <plugin.zip> [--core-archive <core.tar.gz>] [--out <dir>]  Export package manifest and artifacts",
      "  verify --package <manifest>                                     Verify installed contents and evidence against a package",
      "  consent [--auto|--accept-consent] [--timeout <seconds>] [--license-file <path>]  Seed/reuse consent evidence",
      "  desktop [--timeout <seconds>]                                   Start VNC/noVNC + persistent IDE for first-run setup",
      "  matrix [--zsh] [--accept-consent] [--artifacts <dir>] [-- <scenario args>]  Run the managed-policy matrix headful",
      "  evidence [--package <manifest>]                                 Print installed version and digest evidence",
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
      process.exit(err instanceof PackageError ? 2 : 1)
    })
}

#!/usr/bin/env bun

// kilo_mirror: packages/cli/script/build.ts
// Builds the Kilo host (packages/kilo-cli/src/index.ts) into a standalone `kilo` executable for internal releases.
//
// Mirror of packages/cli/script/build.ts (v2.2.6). That script compiles the upstream entry as `opencode` and takes
// no entry option, and changing it would put a Kilo edit into an upstream file. This one keeps the same plugins,
// defines and checks and differs only where marked "Kilo:". Everything that does not depend on the entry (the web
// UI archive, the embedded PTY binary, the artifact scan, the architecture check) is imported from upstream's
// script directory. Keep it in step with the upstream file.
//
// Output layout matches upstream's, so `bun run install:alpha` and the CI smoke test find the binary the same way:
// <outdir>/cli-<os>-<arch>/bin/kilo. Supported flags: --single, --baseline, --target=, --outdir=, --skip-install,
// --skip-web-ui. The release-only targets that CI does not build (musl, baseline) stay available through --target.
// Kilo: KILO_CHANNEL, KILO_VERSION, KILO_BUMP and KILO_RELEASE set the build channel and version. Load before
// `@opencode/script`, which reads the OPENCODE_ names when it loads.
import "../../../script/kilocode/release-env"
import { $ } from "bun"
import { createHash } from "node:crypto"
import { copyFile, mkdir, readdir, rm } from "fs/promises"
import path from "path"
import { Script } from "@opencode/script"
import { embed } from "@opencode/script/highlights"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import type { BunPlugin } from "bun"
import cliPackage from "../../cli/package.json"
import indexingPackage from "../../kilo-indexing/package.json"
import { buildAppArchive } from "../../cli/script/app-assets"
import { verifyArtifact, verifySimulationGraph } from "../../cli/script/verify-artifact"
import { resolveOpencodePty } from "../../cli/script/opencode-pty"
import { NativeArch } from "../../../script/native-arch"
import { bundledModelsSnapshot, modelsSnapshotPlugin } from "../../core/script/models-snapshot"
import { directory } from "../src/env"
import { createBrandingPlugin } from "../src/branding/plugin"
import { hostMirrorsPlugin } from "../src/mirrors"
import { KiloBinary } from "../src/binary"
import { createPluginRuntimePlugin } from "./plugin-runtime"
import { copyTreeSitterWasms } from "./tree-sitter"
// Kilo: the sandbox mutation worker, network relay and seccomp helper ship next to the executable.
import { KiloSandboxWorker } from "./kilocode/kilo-sandbox-worker"
import { KiloSandboxNetwork } from "./kilocode/kilo-sandbox-network"
import { stageBubblewrap } from "./kilocode/bubblewrap" // kilo_port(sandbox:7d95c6cc13bc)

const dir = path.resolve(import.meta.dirname, "..")
// Kilo: internal releases use `kilo`, separate from v1. The upstream target names stay the build's internal names.
const binary = KiloBinary
const upstreamBinary = "opencode"
const outdir = path.resolve(
  dir,
  process.argv.find((arg) => arg.startsWith("--outdir="))?.slice("--outdir=".length) ?? "dist",
)
if (outdir === dir) throw new Error("--outdir must not be the package directory")
process.chdir(dir)

await rm(outdir, { recursive: true, force: true })

const singleFlag = process.argv.includes("--single")
const baselineFlag = process.argv.includes("--baseline")
const requestedTarget = process.argv.find((arg) => arg.startsWith("--target="))?.slice("--target=".length)
const skipInstall = process.argv.includes("--skip-install")
const skipWebUi = process.argv.includes("--skip-web-ui")
const solidPlugin = createSolidTransformPlugin()
// Release builds never read a pre-existing disk cache; keep transforms in-memory across targets of one run.
const brandingPlugin = createBrandingPlugin({ disk: false })
const highlights = Script.preview ? undefined : embed(process.env.OPENCODE_RELEASE_NOTES)
const releaseAssets = new Map<string, Promise<Map<string, string>>>()
const modelsSnapshot = modelsSnapshotPlugin(await bundledModelsSnapshot())
// Kilo: the sandbox helpers are bundled once and copied into every target. kilo_port(sandbox:fb2d03fdb710)
const [kiloSandboxWorker, kiloSandboxNetwork] = await Promise.all([
  KiloSandboxWorker.bundle(),
  KiloSandboxNetwork.bundle(),
])

const allTargets: {
  os: string
  arch: "arm64" | "x64"
  abi?: "musl"
  avx2?: false
}[] = [
  { os: "linux", arch: "arm64" },
  { os: "linux", arch: "x64" },
  { os: "linux", arch: "x64", avx2: false },
  { os: "linux", arch: "arm64", abi: "musl" },
  { os: "linux", arch: "x64", abi: "musl" },
  { os: "linux", arch: "x64", abi: "musl", avx2: false },
  { os: "darwin", arch: "arm64" },
  { os: "darwin", arch: "x64" },
  { os: "darwin", arch: "x64", avx2: false },
  { os: "win32", arch: "arm64" },
  { os: "win32", arch: "x64" },
  { os: "win32", arch: "x64", avx2: false },
]

const targets =
  requestedTarget !== undefined
    ? allTargets.filter((item) => targetName(item) === requestedTarget)
    : singleFlag
      ? allTargets.filter((item) => {
          if (item.os !== process.platform || item.arch !== process.arch) return false
          if (item.avx2 === false) return baselineFlag
          return item.abi === undefined
        })
      : allTargets
if (!targets.length) throw new Error(`Unknown build target: ${requestedTarget}`)

if (!skipInstall) {
  await $`bun install --os="*" --cpu="*" --libc="*" @opentui/core@${cliPackage.dependencies["@opentui/core"]} @opencode/pty@${cliPackage.dependencies["@opencode/pty"]}`
  // Kilo: a platform binding is an optional dependency of @parcel/watcher, so a normal install links only the host's
  // into the package's own node_modules. A cross-compiled build needs every target's package, and publish builds
  // every target in one run.
  await $`bun install --no-save --os="*" --cpu="*" --libc="*" @parcel/watcher@${indexingPackage.dependencies["@parcel/watcher"]}`.cwd(
    path.resolve(dir, "../kilo-indexing"),
  )
}
const appArchive = path.join(dir, ".cache", "bun-app-archive.bin")
await Bun.write(appArchive, await buildAppArchive(Script.channel, Script.version, { skipBuild: skipWebUi }))
const appAssetsPlugin: BunPlugin = {
  name: "opencode-app-assets",
  setup(build) {
    build.onResolve({ filter: /^virtual:opencode-app-assets$/ }, () => ({
      path: "opencode-app-assets",
      namespace: "opencode",
    }))
    build.onLoad({ filter: /^opencode-app-assets$/, namespace: "opencode" }, () => ({
      loader: "js",
      // Embedded as a file, not a string: its bytes go into the executable once and unencoded.
      contents: `import { readFileSync } from "node:fs"
import archive from ${JSON.stringify(appArchive.replaceAll("\\", "/"))} with { type: "file" }
export default () => readFileSync(archive)`,
    }))
  },
}
const pluginRuntimePlugin = createPluginRuntimePlugin()
// Bun drops `export * from "ws"` in this sideEffects-free module, leaving NodeWS.WebSocketServer undefined and
// failing every WebSocket upgrade in the compiled binary. Bun's built-in ws has no PerMessageDeflate.
const wsReexportPlugin: BunPlugin = {
  name: "ws-named-reexports",
  setup(build) {
    build.onLoad({ filter: /platform-node-shared[/\\]dist[/\\]NodeWS\.js$/ }, () => ({
      contents:
        'export { createWebSocketStream, extension, Receiver, Sender, subprotocol, WebSocket, WebSocketServer } from "ws"',
      loader: "js",
    }))
  },
}

// Kilo: playwright-core's bundled `lib/coreBundle.js` lazily requires two optional packages that it does not depend
// on: `chromium-bidi` (only the BiDi-over-CDP path) and `electron` (only the Electron launcher). A Bun build cannot
// resolve either, and the Chromium/CDP path this CLI uses never reaches them, so both resolve to a module that throws
// if it is ever loaded, which keeps a missing package a clear error instead of a silently dead code path.
const playwrightOptionalPlugin: BunPlugin = {
  name: "playwright-optional-deps",
  setup(build) {
    build.onResolve({ filter: /^(chromium-bidi|electron)(\/|$)/ }, (args) => ({
      path: args.path,
      namespace: "playwright-optional",
    }))
    build.onLoad({ filter: /.*/, namespace: "playwright-optional" }, (args) => ({
      contents: `throw Object.assign(new Error(${JSON.stringify(args.path)} + " is not bundled in this build"), { code: "MODULE_NOT_FOUND" })`,
      loader: "js",
    }))
  },
}

for (const item of targets) {
  const opencodePty = await resolveOpencodePty({
    platform: item.os,
    arch: item.arch,
    ...(item.os === "linux" ? { libc: item.abi ?? "glibc" } : {}),
  })
  const opencodePtyPlugin: BunPlugin = {
    name: "opencode-pty-binary",
    setup(build) {
      build.onLoad({ filter: /persistent-pty[/\\]pty-binding\.ts$/ }, () => ({
        loader: "js",
        contents: opencodePty
          ? `import file from ${JSON.stringify(opencodePty.source)} with { type: "file" }
export default { path: file, version: ${JSON.stringify(opencodePty.version)}, sha256: ${JSON.stringify(opencodePty.sha256)} }`
          : "export default undefined",
      }))
    },
  }
  const simulationInputs = new Set<string>()
  const simulationGraphPlugin: BunPlugin = {
    name: "opencode-simulation-graph",
    setup(build) {
      build.onLoad(
        { filter: /packages[/\\]simulation[/\\]src[/\\](frontend[/\\](simulation|server)|control-server)\.ts$/ },
        (args) => void simulationInputs.add(args.path),
      )
    },
  }
  const parcelWatcherPackage = `@parcel/watcher-${item.os}-${item.arch}${item.os === "linux" ? `-${item.abi ?? "glibc"}` : ""}`
  // The platform package is not resolvable from this workspace by name (it is a nested optional dependency), so
  // resolve it from @parcel/watcher's own directory and inject that path.
  const parcelWatcherBinding = Bun.resolveSync(
    parcelWatcherPackage,
    path.dirname(Bun.resolveSync("@parcel/watcher/package.json", path.resolve(dir, "../kilo-indexing"))),
  )
  const parcelWatcherPlugin: BunPlugin = {
    name: "parcel-watcher-binding",
    setup(build) {
      build.onLoad({ filter: /filesystem[/\\]watcher-binding\.ts$/ }, () => ({
        contents: `export default () => require(${JSON.stringify(parcelWatcherBinding)})`,
        loader: "js",
      }))
    },
  }
  // Kilo: the codebase indexing watcher resolves its own binding module. Without this rewrite the compiled worker
  // asks for the platform package at run time with no node_modules next to the executable, so the watcher silently
  // never subscribes (the index stops updating until a restart).
  const parcelWatcherIndexingPlugin: BunPlugin = {
    name: "parcel-watcher-indexing-binding",
    setup(build) {
      build.onLoad({ filter: /indexing[/\\]processors[/\\]watcher-binding\.ts$/ }, () => ({
        contents: `export default () => require(${JSON.stringify(parcelWatcherBinding)})`,
        loader: "js",
      }))
    },
  }
  // The machine link's Iroh binding: this target's native package is embedded, and a target with none (Intel Macs)
  // gets `undefined`, which the server takes as Iroh being unavailable.
  const irohPackage =
    item.os === "darwin" && item.arch === "x64"
      ? undefined
      : `@number0/iroh-${item.os}-${item.arch}${item.os === "linux" ? `-${item.abi === "musl" ? "musl" : "gnu"}` : item.os === "win32" ? "-msvc" : ""}`
  const irohBindingPlugin: BunPlugin = {
    name: "iroh-binding",
    setup(build) {
      build.onLoad({ filter: /machine[/\\]iroh-binding\.ts$/ }, () => ({
        contents: `export default async () => ${irohPackage ? `require(${JSON.stringify(irohPackage)})` : "undefined"}`,
        loader: "js",
      }))
    },
  }
  const target = targetName(item)
  const name = target.replace(upstreamBinary, "cli")
  const executablePath = await compileExecutable(item)
  // Kilo: Bun extracts embedded dylibs on first use. Ship the same bytes as a normal install asset too.
  const renderer =
    item.os === "darwin"
      ? path.dirname(
          Bun.resolveSync(`@opentui/core-darwin-${item.arch}`, path.dirname(Bun.resolveSync("@opentui/core", dir))),
        )
      : undefined
  const rendererPlugin: BunPlugin = {
    name: "packaged-macos-renderer",
    setup(build) {
      if (!renderer) return
      build.onLoad({ filter: /core-darwin-(arm64|x64)[/\\]index\.bun\.js$/ }, async ({ path: file }) => {
        if (path.dirname(file) !== renderer) return
        const bytes = await Bun.file(path.join(renderer, "libopentui.dylib")).arrayBuffer()
        return {
          loader: "js",
          contents: `import { packagedRenderer } from ${JSON.stringify(path.join(dir, "src/packaged-renderer.ts"))}
export default packagedRenderer(${bytes.byteLength}, ${JSON.stringify(createHash("sha256").update(new Uint8Array(bytes)).digest("hex"))}) ?? (await import("./libopentui.dylib", { with: { type: "file" } })).default`,
        }
      })
    },
  }
  console.log(`building ${name}`)
  // Kilo: Linux targets ship a static Bubblewrap next to the executable, for systems without /usr/bin/bwrap. The
  // build checks its digest at run time. KILO_SKIP_BUNDLED_BWRAP=1 skips it (the system Bubblewrap is still used).
  const bwrap =
    item.os === "linux" && process.env.KILO_SKIP_BUNDLED_BWRAP !== "1"
      ? await stageBubblewrap(item.arch as "arm64" | "x64", path.join(outdir, name, "bin")) // kilo_port(sandbox:ea078ae48b40)
      : undefined
  const result = await Bun.build({
    // Kilo: the host entry instead of the upstream CLI entry. It imports the upstream commands and handlers.
    // Upstream's second entrypoint lands next to index.js, where Image.Photon resolves "./photon-worker.js".
    // The Claude folder worker is resolved alongside it; Kilo adds the indexing worker, resolved the same way as "./indexing-worker.js".
    // kilo_port(indexing:d76a31906cd4)
    entrypoints: ["./src/index.ts", "./src/photon-worker.ts", "./src/claude-folder-worker.ts", "./src/indexing-worker.ts"],
    tsconfig: "./tsconfig.json",
    plugins: [
      hostMirrorsPlugin,
      rendererPlugin,
      brandingPlugin,
      appAssetsPlugin,
      solidPlugin,
      parcelWatcherPlugin,
      parcelWatcherIndexingPlugin,
      irohBindingPlugin,
      opencodePtyPlugin,
      pluginRuntimePlugin,
      wsReexportPlugin,
      // Kilo: the optional playwright-core requires (see playwrightOptionalPlugin).
      playwrightOptionalPlugin,
      simulationGraphPlugin,
      modelsSnapshot,
    ],
    external: ["node-gyp"],
    format: "esm",
    minify: true,
    bytecode: true,
    sourcemap: Script.channel === "dev" || Script.channel === "local" ? "inline" : "none",
    splitting: true,
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: true,
      autoloadPackageJson: true,
      target: target.replace(upstreamBinary, "bun") as Bun.Build.CompileTarget,
      ...(executablePath ? { executablePath } : {}),
      outfile: path.join(outdir, name, "bin", binary),
      execArgv: [
        "--smol",
        // Kilo: the user agent names Kilo.
        `--user-agent=kilo/${Script.channel}/${Script.version}/cli`,
        "--use-system-ca",
        "--no-warnings",
        "--",
      ],
      windows: {},
    },
    define: {
      KILO_BRANDING_COMPILED: "true",
      // Kilo: the build channel, which names the session database (src/database.ts).
      KILO_BUILD_CHANNEL: `'${Script.channel}'`,
      OPENCODE_VERSION: `'${Script.version}'`,
      // Kilo: the command name that help and usage text show.
      OPENCODE_CLI_NAME: `'${binary}'`,
      OPENCODE_CHANNEL: `'${Script.channel}'`,
      OPENCODE_ARTIFACT: `'cli'`,
      // Kilo: the app directory, fixed at build time. `src/env.ts` also sets it at runtime, but a bundled build
      // evaluates the `global` chunk (which reads it when it loads) before the entry's own body, so the runtime
      // assignment is too late and the executable would write to `opencode` instead of `kilo`.
      "process.env.OPENCODE_APP_DIR_NAME": JSON.stringify(directory),
      ...(highlights ? { OPENCODE_RELEASE_HIGHLIGHTS: JSON.stringify(highlights) } : {}),
      OPENCODE_LIBC: item.os === "linux" ? `'${item.abi ?? "glibc"}'` : "undefined",
      // Kilo: the codebase indexing watcher names the linux binding package with this value, as OPENCODE_LIBC does
      // for the core watcher. Without it a musl build asks for the glibc binding it does not embed.
      KILO_LIBC: item.os === "linux" ? `'${item.abi ?? "glibc"}'` : "undefined",
      // FFF_LIBC selects the fff native lib variant: "musl" or "gnu".
      FFF_LIBC: item.os === "linux" ? `'${item.abi ?? "gnu"}'` : "undefined",
      ...(item.os === "linux" ? { "process.env.OPENTUI_LIBC": JSON.stringify(item.abi ?? "glibc") } : {}),
      // Kilo: sandbox helper paths, relative to the executable. kilo_port(sandbox:00aa0cba90d1)
      KILO_SANDBOX_MUTATION_WORKER_PATH: JSON.stringify(KiloSandboxWorker.filename),
      KILO_SANDBOX_NETWORK_RELAY_PATH: item.os === "linux" ? JSON.stringify(KiloSandboxNetwork.relay) : "undefined",
      KILO_SANDBOX_SECCOMP_PATH: item.os === "linux" ? JSON.stringify(KiloSandboxNetwork.seccomp) : "undefined",
      KILO_BWRAP_SHA256: bwrap ? `'${bwrap}'` : "undefined",
    },
  })

  if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
  }
  verifySimulationGraph(simulationInputs)
  // Kilo: copy the sandbox helpers and check that the packaged mutation worker runs.
  const bin = path.join(outdir, name, "bin")
  if (renderer) {
    await copyFile(path.join(renderer, "libopentui.dylib"), path.join(bin, "libopentui.dylib"))
    const notices = path.join(bin, "licenses/opentui")
    await mkdir(notices, { recursive: true })
    await Promise.all(
      (await readdir(renderer))
        .filter((file) => /^(LICENSE|PATENTS|AUTHORS|FFMPEG-SOURCE)/.test(file))
        .map((file) => copyFile(path.join(renderer, file), path.join(notices, file))),
    )
  }
  await KiloSandboxWorker.copy(kiloSandboxWorker, bin)
  if (item.os === "linux") await KiloSandboxNetwork.copy(kiloSandboxNetwork, bin, item.arch as "arm64" | "x64")
  if (item.os === process.platform && item.arch === process.arch && !item.abi && item.avx2 !== false)
    await KiloSandboxWorker.smoke(path.join(bin, binary)) // kilo_port(sandbox:980b9e91078b)
  // Kilo: the tree-sitter grammars for codebase indexing, next to the executable where the engine looks for them.
  await copyTreeSitterWasms(bin)
  await NativeArch.verify(path.join(outdir, name, "bin", item.os === "win32" ? `${binary}.exe` : binary), item.arch)

  // Kilo: Linux packages also carry the licenses of the bundled sandbox helpers.
  const license = Bun.file(path.resolve(import.meta.dirname, "../../../LICENSE"))
  if (item.os === "linux") {
    const content = await Promise.all([
      license.text(),
      Bun.file(path.join(bin, "licenses/sandbox-runtime/LICENSE")).text(),
      ...(bwrap
        ? ["NOTICE", "COPYING", "MUSL-COPYRIGHT"].map((file) =>
            Bun.file(path.join(bin, "licenses/bubblewrap", file)).text(),
          )
        : []),
    ])
    await Bun.write(path.join(outdir, name, "LICENSE"), content.join("\n\n---\n\n"))
  }
  if (item.os !== "linux") await Bun.write(path.join(outdir, name, "LICENSE"), license)

  // Kilo: the platform packages have the same names as v1's. script/publish.ts publishes them with the `kilo-v2` npm
  // dist-tag, so v1's `latest` and `rc` tags do not change.
  await Bun.write(
    path.join(outdir, name, "package.json"),
    JSON.stringify(
      {
        name: `@kilocode/${name}`,
        version: Script.version,
        license: item.os === "linux" ? "SEE LICENSE IN LICENSE" : "MIT",
        repository: { type: "git", url: "git+https://github.com/Kilo-Org/kilocode.git" },
        os: [item.os],
        cpu: [item.arch],
      },
      null,
      2,
    ),
  )
  await verifyArtifact(path.join(outdir, name))
}

async function compileExecutable(item: (typeof allTargets)[number]) {
  const release = process.env.BUN_COMPILE_RELEASE
  if (!release) return

  const platform = item.os === "win32" ? "windows" : item.os
  const name = [
    "bun",
    platform,
    item.arch === "arm64" ? "aarch64" : item.arch,
    item.abi,
    item.avx2 === false ? "baseline" : undefined,
  ]
    .filter(Boolean)
    .join("-")
  const cache = path.join(outdir, ".bun", release)
  const executable = path.join(cache, name, item.os === "win32" ? "bun.exe" : "bun")
  if (await Bun.file(executable).exists()) return executable

  await mkdir(cache, { recursive: true })
  const archive = path.join(cache, `${name}.zip`)
  const assets = await compileReleaseAssets(release)
  const url = assets.get(`${name}.zip`)
  if (!url) throw new Error(`Bun release ${release} does not include ${name}.zip`)
  const sumsUrl = assets.get("SHASUMS256.txt")
  if (!sumsUrl) throw new Error(`Bun release ${release} does not include SHASUMS256.txt`)
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  const headers = { Accept: "application/octet-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  const [response, sums] = await Promise.all([fetch(url, { headers }), fetch(sumsUrl, { headers })])
  if (!response.ok) throw new Error(`Failed to download ${name} from Bun release ${release}: ${response.status}`)
  if (!sums.ok) throw new Error(`Failed to download Bun release ${release} checksums: ${sums.status}`)
  const expected = (await sums.text())
    .split("\n")
    .find((line) => line.trimEnd().endsWith(`  ${name}.zip`))
    ?.split(/\s+/)[0]
  if (!expected) throw new Error(`Missing checksum for ${name}.zip in Bun release ${release}`)
  // Stream to disk instead of `Bun.write(archive, response)`: passing the Response object
  // hangs forever if it gets GC'd mid-download (https://github.com/oven-sh/bun/issues/40278).
  const hash = createHash("sha256")
  const sink = Bun.file(archive).writer()
  for await (const chunk of response.body!) {
    hash.update(chunk)
    await sink.write(chunk)
  }
  await sink.end()
  if (hash.digest("hex") !== expected) {
    await rm(archive)
    throw new Error(`Checksum mismatch for ${name}.zip in Bun release ${release}`)
  }
  await $`unzip -oq ${archive} -d ${cache}`
  await rm(archive)
  return executable
}

function compileReleaseAssets(release: string) {
  const existing = releaseAssets.get(release)
  if (existing) return existing
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  // Beta builds each CLI in its own job; authenticated requests avoid the per-IP limit on shared runners.
  const pending = fetch(`https://api.github.com/repos/oven-sh/bun/releases/tags/${release}?cache=${Date.now()}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`Failed to resolve Bun release ${release}: ${response.status}`)
      const data: unknown = await response.json()
      if (typeof data !== "object" || data === null || !("assets" in data) || !Array.isArray(data.assets)) {
        throw new Error(`Bun release ${release} returned invalid metadata`)
      }
      return new Map(
        data.assets
          .filter(
            (asset): asset is { name: string; url: string } =>
              typeof asset === "object" &&
              asset !== null &&
              "name" in asset &&
              typeof asset.name === "string" &&
              "url" in asset &&
              typeof asset.url === "string",
          )
          .map((asset) => [asset.name, asset.url]),
      )
    })
    .catch((error) => {
      releaseAssets.delete(release)
      throw error
    })
  releaseAssets.set(release, pending)
  return pending
}

function targetName(item: (typeof allTargets)[number]) {
  return [
    upstreamBinary,
    item.os === "win32" ? "windows" : item.os,
    item.arch,
    item.avx2 === false ? "baseline" : undefined,
    item.abi,
  ]
    .filter(Boolean)
    .join("-")
}

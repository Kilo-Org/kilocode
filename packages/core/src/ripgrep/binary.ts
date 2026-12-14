import path from "path"
import { Context, Effect, Layer, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http"
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { CrossSpawnSpawner } from "../cross-spawn-spawner"
import { makeGlobalNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import { FSUtil } from "../fs-util"
import { Global } from "../global"
import { which } from "../util/which"

export namespace RipgrepBinary {
  const VERSION = "15.1.0"
  const PLATFORM = {
    "arm64-darwin": { platform: "aarch64-apple-darwin", extension: "tar.gz" },
    "arm64-linux": { platform: "aarch64-unknown-linux-gnu", extension: "tar.gz" },
    "x64-darwin": { platform: "x86_64-apple-darwin", extension: "tar.gz" },
    "x64-linux": { platform: "x86_64-unknown-linux-musl", extension: "tar.gz" },
    "arm64-win32": { platform: "aarch64-pc-windows-msvc", extension: "zip" },
    "ia32-win32": { platform: "i686-pc-windows-msvc", extension: "zip" },
    "x64-win32": { platform: "x86_64-pc-windows-msvc", extension: "zip" },
  } as const

  interface Interface {
    readonly filepath: Effect.Effect<string, Error>
  }

  export class Service extends Context.Service<Service, Interface>()("@opencode/RipgrepBinary") {}

  // kilocode_change start - Windows zip extraction prefers a reliable extractor and verifies its output.
  // Windows PowerShell 5.1 can report success from Expand-Archive while writing nothing, so the expected
  // executable is checked after every attempt and the next extractor runs when it is missing.
  const EXTRACTORS = ["pwsh.exe", "tar", "powershell.exe"] as const

  export function extractors(find: (name: string) => boolean) {
    return EXTRACTORS.filter((name) => name === "powershell.exe" || find(name))
  }

  export function unzipArgs(name: string, archive: string, dir: string) {
    if (name === "tar") return ["-xf", archive, "-C", dir]
    const quote = (value: string) => value.replaceAll("'", "''")
    return [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$global:ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath '${quote(archive)}' -DestinationPath '${quote(dir)}' -Force`,
    ]
  }

  const rg = (dir: string, config: (typeof PLATFORM)[keyof typeof PLATFORM]) =>
    path.join(dir, `ripgrep-${VERSION}-${config.platform}`, process.platform === "win32" ? "rg.exe" : "rg")

  // Keeps the aggregated error, which the cached `filepath` effect retains, small.
  const tail = (text: string) => {
    const trimmed = text.trim()
    return trimmed.length > 2048 ? `...${trimmed.slice(-2048)}` : trimmed
  }

  export function unzip(opts: {
    names: readonly string[]
    archive: string
    dir: (name: string) => Effect.Effect<string>
    run: (name: string, args: string[]) => Effect.Effect<{ stdout: string; stderr: string; code: number }, unknown>
    made: (dir: string) => Effect.Effect<boolean>
  }): Effect.Effect<string, Error> {
    return Effect.gen(function* () {
      const failed: string[] = []
      // Every attempt extracts into its own empty directory so a partial write from an earlier
      // attempt cannot be mistaken for output from this one.
      for (const name of opts.names) {
        const dir = yield* opts.dir(name.replaceAll(".", "-"))
        const result = yield* opts.run(name, unzipArgs(name, opts.archive, dir)).pipe(
          Effect.map((out) => {
            const output = tail(`${out.stderr}\n${out.stdout}`)
            return { ok: out.code === 0, detail: `${name} exited ${out.code}${output ? `: ${output}` : ""}` }
          }),
          Effect.catch((err) =>
            Effect.succeed({ ok: false, detail: `${name} failed: ${err instanceof Error ? err.message : String(err)}` }),
          ),
        )
        if (result.ok && (yield* opts.made(dir))) return dir
        failed.push(result.ok ? `${name} exited 0 but wrote no ripgrep executable` : result.detail)
      }
      return yield* Effect.fail(new Error(`failed to extract ripgrep archive; tried ${failed.join("; ")}`))
    })
  }
  // kilocode_change end

  const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
      const spawner = yield* ChildProcessSpawner

      const run = Effect.fnUntraced(function* (command: string, args: string[]) {
        const handle = yield* spawner.spawn(ChildProcess.make(command, args, { extendEnv: true, stdin: "ignore" }))
        const [stdout, stderr, code] = yield* Effect.all(
          [
            Stream.mkString(Stream.decodeText(handle.stdout)),
            Stream.mkString(Stream.decodeText(handle.stderr)),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        )
        return { stdout, stderr, code }
      }, Effect.scoped)

      const extract = Effect.fnUntraced(function* (
        archive: string,
        config: (typeof PLATFORM)[keyof typeof PLATFORM],
        target: string,
      ) {
        const base = yield* fs.makeTempDirectoryScoped({ directory: Global.Path.bin, prefix: "ripgrep-" })
        // kilocode_change start - zip extraction returns the directory that actually produced the executable
        const dir =
          config.extension !== "zip"
            ? base
            : yield* unzip({
                names: extractors((name) => which(name) != null),
                archive,
                dir: (name) => {
                  const child = path.join(base, name)
                  return fs.ensureDir(child).pipe(Effect.orDie, Effect.as(child))
                },
                run: (name, args) => run(name, args),
                made: (out) => fs.isFile(rg(out, config)).pipe(Effect.orDie),
              })
        const extracted = rg(dir, config)
        // kilocode_change end

        if (config.extension === "tar.gz") {
          const result = yield* run("tar", ["-xzf", archive, "-C", base])
          if (result.code !== 0)
            throw new Error(
              result.stderr.trim() || result.stdout.trim() || `ripgrep extraction failed with code ${result.code}`,
            )
        }

        if (!(yield* fs.isFile(extracted))) throw new Error(`ripgrep archive did not contain executable: ${extracted}`)

        yield* fs.copyFile(extracted, target)
        if (process.platform !== "win32") yield* fs.chmod(target, 0o755)
      }, Effect.scoped)

      return Service.of({
        filepath: yield* Effect.cached(
          Effect.gen(function* () {
            // kilocode_change - Git for Windows may expose an incompatible MSYS rg.exe
            const system = yield* Effect.sync(() => (process.platform === "win32" ? undefined : which("rg")))
            if (system && (yield* fs.isFile(system).pipe(Effect.orDie))) return system

            const target = path.join(Global.Path.bin, `rg${process.platform === "win32" ? ".exe" : ""}`)
            if (yield* fs.isFile(target).pipe(Effect.orDie)) return target

            const platformKey = `${process.arch}-${process.platform}` as keyof typeof PLATFORM
            const config = PLATFORM[platformKey]
            if (!config) throw new Error(`unsupported platform for ripgrep: ${platformKey}`)

            const filename = `ripgrep-${VERSION}-${config.platform}.${config.extension}`
            const url = `https://github.com/BurntSushi/ripgrep/releases/download/${VERSION}/${filename}`
            const archive = path.join(Global.Path.bin, filename)

            yield* Effect.logInfo("downloading ripgrep", { url })
            yield* fs.ensureDir(Global.Path.bin).pipe(Effect.orDie)
            const bytes = yield* HttpClientRequest.get(url).pipe(
              http.execute,
              Effect.flatMap((response) => response.arrayBuffer),
              Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause)))),
            )
            if (bytes.byteLength === 0) throw new Error(`failed to download ripgrep from ${url}`)

            yield* fs.writeWithDirs(archive, new Uint8Array(bytes))
            yield* extract(archive, config, target)
            yield* fs.remove(archive, { force: true }).pipe(Effect.ignore)
            return target
          }),
        ),
      })
    }),
  )

  export const node = makeGlobalNode({
    service: Service,
    layer: layer,
    deps: [FSUtil.node, httpClient, CrossSpawnSpawner.node],
  })
}

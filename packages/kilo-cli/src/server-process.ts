// kilo_mirror: packages/cli/src/server-process.ts
// Kilo-owned mirror of @opencode/cli/server-process: adds authenticated remote HTTP aliases.
export * as ServerProcess from "./server-process"

import { NodeServices } from "@effect/platform-node"
import { Service } from "@opencode/client/effect/service"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { OPENCODE_ARTIFACT, OPENCODE_CHANNEL, OPENCODE_VERSION } from "@opencode/cli/version"
import { AppProcess } from "@opencode/util/process"
import { randomBytes, randomUUID } from "node:crypto"
import { Effect, Option, Redacted, Schema } from "effect"
import { PersistentPty } from "@opencode/schema/persistent-pty"
import { HttpServer } from "effect/http"
import { NetAddress } from "effect/net"
import { Env } from "@opencode/cli/env"
import { PortOwner } from "@opencode/cli/services/port-owner"
import { ServiceConfig } from "@opencode/cli/services/service-config"
import { RetainedImage } from "@opencode/cli/services/retained-image"
import { ServiceRegistration } from "@opencode/cli/services/service-registration"
import { RemoteTunnel } from "@opencode/cli/services/remote-tunnel"
import { WebUi } from "@opencode/cli/services/web-ui"
import { databasePath } from "@opencode/cli/database-path"
import { KiloBinary } from "./binary"
import { KiloDatabase } from "./database"
import { MigrationGate } from "./migration/gate"
import { MigrationRestart } from "./migration/restart"
import { RemoteHttp } from "./remote/http"

export type Mode = "default" | "service" | "stdio"

export type Options = {
  readonly mode: Mode
  readonly hostname?: string
  readonly port?: number
  readonly cors?: readonly string[]
  readonly overrides?: LayerNode.Replacements // kilocode_change(host) seam - service replacements an embedding entry passes to the server
  readonly managedReconnect?: boolean
}

// The process effect lives until server shutdown; tracing it would parent every request to one process-lifetime trace.
export const run = Effect.fnUntraced(function* (options: Options) {
  // Kilo: once the move to Kilo v2 opens `kilo.db`, a server the store gate kept in memory starts again on it, on the
  // same port and with the same password, so clients only reconnect (./migration/restart).
  const relaunch: Relaunch = {}
  while (true) {
    const restarted = yield* processEffect(options, relaunch).pipe(
      Effect.as(false),
      Effect.raceFirst(MigrationRestart.requested.pipe(Effect.as(true))),
      Effect.provide(
        LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {
          replacements: [
            Global.node.replace(
              Global.layerWith(process.env.OPENCODE_CONFIG_DIR ? { config: process.env.OPENCODE_CONFIG_DIR } : {}),
            ),
          ],
        }),
      ),
      Effect.provide(NodeServices.layer),
    )
    if (!restarted) return
    yield* Effect.promise(() => KiloDatabase.select(process.env))
  }
})

/** Kilo: the port and password of the first start, which a restart onto `kilo.db` keeps. */
type Relaunch = { port?: number; password?: string }

const processEffect = Effect.fnUntraced(function* (options: Options, relaunch: Relaunch) {
  const inherited = process.env.OPENCODE_PTY_HANDOFF
  delete process.env.OPENCODE_PTY_HANDOFF
  const handoff =
    inherited === undefined
      ? undefined
      : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PersistentPty.Handoff))(inherited).pipe(
          Effect.catch(() =>
            Effect.logWarning("Ignoring invalid PTY restart handoff; persistent terminals will start fresh").pipe(
              Effect.as(undefined),
            ),
          ),
        )
  const global = yield* Global.Service
  // A sandbox may deny $HOME; the service then keeps the cwd it was launched from.
  if (options.mode === "service")
    yield* Effect.try(() => process.chdir(global.home)).pipe(
      Effect.catch((cause) => Effect.logWarning("failed to change service directory to home", { cause })),
    )
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const foreground = options.mode === "default"
      const registrationFile = options.mode === "service" ? yield* ServiceConfig.registrationFile() : undefined
      const config = options.mode === "service" ? yield* ServiceConfig.read() : {}
      const hostname = options.hostname ?? config.hostname ?? "127.0.0.1"
      const port =
        relaunch.port ??
        options.port ??
        config.port ??
        (options.mode === "service" ? ServiceConfig.defaultPort() : undefined)
      const findIncumbent =
        registrationFile !== undefined && port !== undefined
          ? Service.incumbent({ file: registrationFile, url: serviceURL(hostname, port) })
          : undefined
      if (findIncumbent !== undefined && (yield* findIncumbent) !== undefined) return
      // Desktop can launch the service directly without injecting its saved environment.
      Object.assign(process.env, ServiceConfig.processEnv(config.env))
      // Keep a package-manager or curl install replaceable while the service runs; Desktop updates its own copy.
      if (options.mode === "service" && process.platform === "win32" && RetainedImage.installed(global.home))
        yield* RetainedImage.retain(global.cache, "service")
      const { start } = yield* Effect.promise(() => import("@opencode/server/process"))
      const environmentPassword = yield* Env.password
      // Keep the lease credential out of the environment inherited by tools.
      if (options.mode === "stdio") {
        delete process.env.OPENCODE_PASSWORD
        delete process.env.OPENCODE_SERVER_PASSWORD
      }
      const first = relaunch.password === undefined
      const password =
        relaunch.password ??
        (options.mode === "service"
          ? config.password || randomBytes(32).toString("base64url")
          : environmentPassword
            ? Redacted.value(environmentPassword)
            : randomBytes(32).toString("base64url"))
      if (!password) return yield* Effect.fail(new Error("Missing server password"))
      const instanceID = randomUUID()
      const transform = yield* WebUi.handler()
      const remote = { urls: [] as ReadonlyArray<string> }
      const launch = start(
        {
          app: {
            name: process.env.OPENCODE_CLIENT ?? OPENCODE_ARTIFACT,
            version: OPENCODE_VERSION,
            channel: OPENCODE_CHANNEL,
          },
          hostname,
          port,
          cors: options.cors ?? config.cors,
          managedReconnect: options.managedReconnect,
          // Kilo: the move to Kilo v2 converts the v1 store with the user's choices (./migration/engine), never upstream's
          // startup conversion, which converts every session as soon as a server opens the store.
          v1Migration: false,
          password,
          pty: { handoff },
          simulation: truthy(process.env.OPENCODE_SIMULATE),
          database: {
            path: databasePath(global.data),
          },
          models: {
            url: process.env.OPENCODE_MODELS_URL,
            file: process.env.OPENCODE_MODELS_PATH,
            fetch: !truthy(process.env.OPENCODE_DISABLE_MODELS_FETCH),
          },
          config: {
            directory: process.env.OPENCODE_CONFIG_DIR,
            project: !truthy(
              process.env.OPENCODE_CONFIG_PROJECT_DISABLE ?? process.env.OPENCODE_DISABLE_PROJECT_CONFIG,
            ),
            // Config reads .claude only for skills; CLAUDE.md is gated under instructions.
            claude: !(
              truthy(process.env.OPENCODE_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS)
            ),
            file: process.env.OPENCODE_CONFIG,
            content: process.env.OPENCODE_CONFIG_CONTENT,
          },
          instructions: {
            claude: !(
              truthy(process.env.OPENCODE_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT)
            ),
          },
          windows: {
            gitbash: process.env.OPENCODE_GIT_BASH_PATH,
          },
          fs: {
            filewatcher: !truthy(process.env.OPENCODE_FILEWATCHER_DISABLE ?? process.env.OPENCODE_DISABLE_FILEWATCHER),
            fff:
              process.env.OPENCODE_DISABLE_FFF === undefined
                ? process.platform !== "win32"
                : !truthy(process.env.OPENCODE_DISABLE_FFF),
          },
          experimental: {
            push: {
              relays: process.env.OPENCODE_EXPERIMENTAL_PUSH_RELAYS?.split(","),
            },
          },
        },
        registrationFile === undefined
          ? undefined
          : {
              onListen: (address, shutdown) =>
                Effect.gen(function* () {
                  if (!config.password) yield* ServiceConfig.password(password)
                  return yield* ServiceRegistration.register({
                    address,
                    password,
                    id: instanceID,
                    file: registrationFile,
                    shutdown,
                  })
                }),
            },
        // Kilo: on a machine with Kilo v1 data the server serves only the move to Kilo v2 until it is done.
        (app) => MigrationGate.transform(global.data, password)(RemoteHttp.transform(transform ? transform(app) : app)),
        () => remote.urls,
        options.overrides,
        first && options.mode === "stdio" && process.env.OPENCODE_PRIVATE_TUI_LEASE === "1"
          ? (address) => console.log(JSON.stringify({ bound: HttpServer.formatAddress(address) }))
          : undefined,
      )
      const server = yield* launch.pipe(
        Effect.catch((error) => {
          if (findIncumbent === undefined || !addressInUse(error)) return Effect.fail(error)
          return Effect.gen(function* () {
            const deadline = Date.now() + 15_000
            while (Date.now() < deadline) {
              const found = yield* findIncumbent.pipe(Effect.timeoutOption(deadline - Date.now()))
              if (Option.isSome(found) && found.value !== undefined) return
              yield* Effect.sleep("100 millis")
              if (Date.now() >= deadline) break
              // Failed binds close their scope; a successful bind may take longer than this window to boot.
              const server = yield* launch.pipe(Effect.catchIf(addressInUse, () => Effect.void))
              if (server !== undefined) return server
            }
            const owner = port === undefined ? undefined : yield* PortOwner.describe(port, hostname)
            return yield* Effect.fail(
              new Error(
                `Managed service port ${port} on ${hostname} is already in use by ${owner ?? "another process"}. ` +
                  // Kilo: the branding loader renames commands only in the upstream file, so the mirror names the binary.
                  `Configure another port with \`${KiloBinary} service set port <port>\` and start the service again.`,
                { cause: error },
              ),
            )
          })
        }),
      )
      if (server === undefined) return
      if (registrationFile !== undefined && config.remote !== undefined && NetAddress.isInetAddress(server.address)) {
        const bound = NetAddress.formatIp(server.address.address)
        // A wildcard bind also listens on loopback, which is all the tunnel needs to reach.
        const target =
          bound === "0.0.0.0" || bound === "::"
            ? `127.0.0.1:${server.address.port}`
            : NetAddress.formatInet(server.address)
        yield* Effect.forkScoped(
          RemoteTunnel.run({
            route: config.remote.route,
            target,
            onURL: (url) => {
              remote.urls = url === undefined ? [] : [url]
            },
          }),
        )
      }
      if (NetAddress.isInetAddress(server.address)) relaunch.port = server.address.port
      relaunch.password = password
      const url = HttpServer.formatAddress(server.address)
      if (first) console.log(options.mode === "stdio" ? JSON.stringify({ url }) : `server listening on ${url}`)
      if (first && foreground && !environmentPassword) console.log(`server password ${password}`)
      return yield* options.mode === "service"
        ? server.shutdown
        : options.mode === "stdio"
          ? waitForStdinClose()
          : Effect.never
    }).pipe(Effect.annotateLogs({ role: "server" })),
  )
})

function serviceURL(hostname: string, port: number) {
  return `http://${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}`
}

function truthy(value?: string) {
  return value === "1" || value?.toLowerCase() === "true"
}

function addressInUse(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && error.code === "EADDRINUSE") return true
  return "cause" in error && addressInUse(error.cause)
}

function waitForStdinClose() {
  return Effect.callback<void>((resume) => {
    const close = () => resume(Effect.void)
    process.stdin.once("end", close)
    process.stdin.once("close", close)
    process.stdin.resume()
    if (process.stdin.readableEnded || process.stdin.destroyed) close()
    return Effect.sync(() => {
      process.stdin.off("end", close)
      process.stdin.off("close", close)
      process.stdin.pause()
    })
  })
}

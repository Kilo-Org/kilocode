import { expect, test } from "bun:test"
import path from "node:path"
import { KiloBinary } from "../src/binary"
import { KiloBranding } from "../src/branding/text"

// The branding loader renames `opencode <command>` only in the upstream files it lists, so a command hint the mirror
// copies stays unbranded unless the mirror names the Kilo binary itself. The mirror is compared with the upstream
// file as the host loads it (branded): a hint that reads `opencode ...` again, or any other drift, fails here.
test("server process mirror differs from the branded upstream file only at host integration points", async () => {
  const file = path.join(import.meta.dir, "../../cli/src/server-process.ts")
  const upstream = KiloBranding.transform(file, await Bun.file(file).text())
  // The registry marker added by #16130 is not part of the upstream comparison.
  const mirror = (await Bun.file(path.join(import.meta.dir, "../src/server-process.ts")).text())
    .replaceAll("\r\n", "\n")
    .replace(/^\/\/ kilo_mirror: \S+\n/, "")
  const replace = (source: string, from: string, to: string) => {
    expect(source.split(from)).toHaveLength(2)
    return source.replace(from, to)
  }
  const imports = [
    "version",
    "env",
    "services/port-owner",
    "services/service-config",
    "services/retained-image",
    "services/service-registration",
    "services/remote-tunnel",
    "services/web-ui",
    "database-path",
  ].reduce(
    (source, name) => replace(source, `from "./${name}"`, `from "@opencode/cli/${name}"`),
    "// Kilo-owned mirror of @opencode/cli/server-process: adds authenticated remote HTTP aliases.\n" + upstream,
  )
  const edits = [
    [
      'import { databasePath } from "@opencode/cli/database-path"',
      'import { databasePath } from "@opencode/cli/database-path"\nimport { KiloBinary } from "./binary"\nimport { KiloDatabase } from "./database"\nimport { MigrationGate } from "./migration/gate"\nimport { MigrationRestart } from "./migration/restart"\nimport { RemoteHttp } from "./remote/http"',
    ],
    // On a machine with Kilo v1 data the server serves only the move to Kilo v2 until it is done (./migration/gate).
    [
      "        transform,\n",
      "        // Kilo: on a machine with Kilo v1 data the server serves only the move to Kilo v2 until it is done.\n" +
        "        (app) => MigrationGate.transform(global.data, password)(RemoteHttp.transform(transform ? transform(app) : app)),\n",
    ],
    ["options.overrides, // kilocode_change(host) seam - pass the overrides through", "options.overrides,"],
    // The private TUI lease publishes the bound address before the routes are ready. Only the stdio server a TUI
    // starts opts in, and the client waits for the normal ready line before its first request.
    [
      "options.overrides,",
      'options.overrides,\n        options.mode === "stdio" && process.env.OPENCODE_PRIVATE_TUI_LEASE === "1"\n          ? (address) => console.log(JSON.stringify({ bound: HttpServer.formatAddress(address) }))\n          : undefined,',
    ],
    // The host selects the runtime docs contract; the mirror keeps the upstream options type and forwards it.
    [
      "  readonly overrides?: LayerNode.Replacements // kilocode_change(host) seam - service replacements an embedding entry passes to the server\n}",
      "  readonly overrides?: LayerNode.Replacements // kilocode_change(host) seam - service replacements an embedding entry passes to the server\n  readonly managedReconnect?: boolean\n}",
    ],
    [
      "          cors: options.cors ?? config.cors,\n          password,",
      "          cors: options.cors ?? config.cors,\n          managedReconnect: options.managedReconnect,\n          password,",
    ],
    // Only the Kilo migration engine converts a Kilo v1 store, with the user's choices.
    [
      "          managedReconnect: options.managedReconnect,\n",
      "          managedReconnect: options.managedReconnect,\n" +
        "          // Kilo: the move to Kilo v2 converts the v1 store with the user's choices (./migration/engine), never upstream's\n" +
        "          // startup conversion, which converts every session as soon as a server opens the store.\n" +
        "          v1Migration: false,\n",
    ],
    // The hint the branding loader produces for the upstream file is the text the mirror renders.
    [
      `"Configure another port with \`${KiloBinary} service set port <port>\` and start the service again.",`,
      "// Kilo: the branding loader renames commands only in the upstream file, so the mirror names the binary.\n" +
        "                  `Configure another port with \\`${KiloBinary} service set port <port>\\` and start the service again.`,",
    ],
    // Once the move to Kilo v2 opens `kilo.db`, a server the store gate kept in memory starts again on it, on the same
    // port and with the same password (./migration/restart).
    [
      "export const run = Effect.fnUntraced(function* (options: Options) {\n  return yield* processEffect(options).pipe(\n    Effect.provide(\n      LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {\n        replacements: [\n          Global.node.replace(\n            Global.layerWith(process.env.OPENCODE_CONFIG_DIR ? { config: process.env.OPENCODE_CONFIG_DIR } : {}),\n          ),\n        ],\n      }),\n    ),\n    Effect.provide(NodeServices.layer),\n  )\n})\n",
      "export const run = Effect.fnUntraced(function* (options: Options) {\n  // Kilo: once the move to Kilo v2 opens `kilo.db`, a server the store gate kept in memory starts again on it, on the\n  // same port and with the same password, so clients only reconnect (./migration/restart).\n  const relaunch: Relaunch = {}\n  while (true) {\n    const restarted = yield* processEffect(options, relaunch).pipe(\n      Effect.as(false),\n      Effect.raceFirst(MigrationRestart.requested.pipe(Effect.as(true))),\n      Effect.provide(\n        LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {\n          replacements: [\n            Global.node.replace(\n              Global.layerWith(process.env.OPENCODE_CONFIG_DIR ? { config: process.env.OPENCODE_CONFIG_DIR } : {}),\n            ),\n          ],\n        }),\n      ),\n      Effect.provide(NodeServices.layer),\n    )\n    if (!restarted) return\n    yield* Effect.promise(() => KiloDatabase.select(process.env))\n  }\n})\n",
    ],
    [
      "const processEffect = Effect.fnUntraced(function* (options: Options) {",
      "/** Kilo: the port and password of the first start, which a restart onto `kilo.db` keeps. */\ntype Relaunch = { port?: number; password?: string }\n\nconst processEffect = Effect.fnUntraced(function* (options: Options, relaunch: Relaunch) {",
    ],
    [
      '      const port = options.port ?? config.port ?? (options.mode === "service" ? ServiceConfig.defaultPort() : undefined)\n',
      '      const port =\n        relaunch.port ??\n        options.port ??\n        config.port ??\n        (options.mode === "service" ? ServiceConfig.defaultPort() : undefined)\n',
    ],
    [
      '      const password =\n        options.mode === "service"\n          ? config.password || randomBytes(32).toString("base64url")\n          : environmentPassword\n            ? Redacted.value(environmentPassword)\n            : randomBytes(32).toString("base64url")\n      if',
      '      const first = relaunch.password === undefined\n      const password =\n        relaunch.password ??\n        (options.mode === "service"\n          ? config.password || randomBytes(32).toString("base64url")\n          : environmentPassword\n            ? Redacted.value(environmentPassword)\n            : randomBytes(32).toString("base64url"))\n      if',
    ],
    [
      '        options.mode === "stdio" && process.env.OPENCODE_PRIVATE_TUI_LEASE === "1"\n',
      '        first && options.mode === "stdio" && process.env.OPENCODE_PRIVATE_TUI_LEASE === "1"\n',
    ],
    [
      '      const url = HttpServer.formatAddress(server.address)\n      console.log(options.mode === "stdio" ? JSON.stringify({ url }) : `server listening on ${url}`)\n      if (foreground && !environmentPassword) console.log(`server password ${password}`)\n',
      '      if (NetAddress.isInetAddress(server.address)) relaunch.port = server.address.port\n      relaunch.password = password\n      const url = HttpServer.formatAddress(server.address)\n      if (first) console.log(options.mode === "stdio" ? JSON.stringify({ url }) : `server listening on ${url}`)\n      if (first && foreground && !environmentPassword) console.log(`server password ${password}`)\n',
    ],
  ] as const
  expect(mirror).toBe(edits.reduce((source, [from, to]) => replace(source, from, to), imports))
})

// The server gate of the move to Kilo v2 (host composition, rung 2): on a machine with Kilo v1 data, every server the
// host starts serves only the move until it is done. Clients then show the welcome, progress and report screens, and
// nothing a client does in v2 before or during the move can touch a file Kilo v1 also uses.
//
// The gate wraps the whole HTTP app in ../server-process, outside the routes, so it holds from the first request on,
// also while plugins load. It answers only authorized requests: an unauthorized one goes on to the server, which
// refuses it as usual, so the gate says nothing about the machine to a caller without the password.
//
// A refused call fails with HTTP 503 and `KiloMigrationRequired`, never `SessionNotFoundError`: a client that prunes
// sessions the server reports missing (VS Code's Agent Manager) keeps v1's entries in `.kilo/agent-manager.json`.
// Design: migration-tracking/technical-notes/v1-to-v2-migration.md, "The server gate".
export * as MigrationGate from "./gate"

import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import type { ServerProcess } from "@opencode/server/process"
import { ServerAuth } from "@opencode/server/auth"
import { authorizedRequest } from "@opencode/server/middleware/authorization"
import { Effect, Option } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { existsSync } from "node:fs"
import { KiloBinary } from "../binary"
import { KiloDatabase } from "../database"
import { MigrationRestart } from "./restart"
import { KiloV1Store } from "../v1-store"

/** The tag of the refused-call error. Clients tell it apart from every other error by this tag or by `code`. */
export const tag = "KiloMigrationRequired"

/** The states in which the gate is open: nothing to move, or the move is done. */
const open = new Set<KiloMigrationRpc.State>(["no_v1_data", "done"])

/**
 * What the welcome and progress screens need: the migration RPC, the server info, the event stream (for the
 * migration's `status` and `sessions` events), the plugin list (clients wait for the migration plugin before they call
 * it) and upstream's migration status, which the TUI polls. Every other call is refused until the move is done.
 */
export function allowed(method: string, pathname: string) {
  if (method === "POST" && pathname.startsWith("/api/rpc/kilocode.migration/")) return true
  if (method !== "GET") return false
  return ["/api/info", "/api/event", "/api/plugin", "/api/experimental/migration/v1"].includes(pathname)
}

export type Machine = {
  /** The Kilo data folder, which holds `v2-install.json`. */
  readonly data: string
  /** The session store this build opens. */
  readonly store: string
  readonly held?: boolean
}

/**
 * Where the machine stands for the gate: the state in `v2-install.json`, `unreadable` when that file can't be decoded
 * (the gate stays closed, as the store gate does), or without the file `pending` when the store holds Kilo v1 data and
 * `no_v1_data` when it is missing or a v2 store.
 */
export function state(machine: Machine): KiloMigrationRpc.State | "unreadable" {
  const install = KiloDatabase.readInstall(machine.data)
  if (install.kind === "unreadable") return "unreadable"
  const current = install.kind === "found" ? install.record.migration.state : storeState(machine.store)
  return MigrationRestart.seen(current, machine.held ?? false)
}

/**
 * Without `v2-install.json` the answer can't change while this process runs: v1 data stays until a confirmed move
 * converts it, which writes the file first, and a store that was missing or a v2 store never becomes a v1 store. So
 * it is read once per store, and the read (a read-only open that can wait for a lock) stays off the request path.
 */
const stores = new Map<string, "pending" | "no_v1_data">()

function storeState(store: string) {
  const known = stores.get(store)
  if (known) return known
  const found = !existsSync(store) || KiloV1Store.holdsV2Store(store) ? "no_v1_data" : "pending"
  stores.set(store, found)
  return found
}

/** The refused-call answer: how to finish the move, and the state it is in. */
export function refusal(machine: Machine, current: KiloMigrationRpc.State | "unreadable") {
  return HttpServerResponse.jsonUnsafe(
    {
      _tag: tag,
      code: "migration_required",
      state: current,
      message:
        current === "unreadable"
          ? `The record of the move to Kilo v2 (${KiloDatabase.readInstall(machine.data).file}) can't be read, so Kilo serves only the move until it is valid again.`
          : `This machine has Kilo v1 data that hasn't moved to Kilo v2 yet, so Kilo serves only the move until it is done. To finish the move, open Kilo in a terminal (\`${KiloBinary}\`), in VS Code or in Kilo Desktop, or run \`${KiloBinary} migrate\`.`,
    },
    { status: 503 },
  )
}

/**
 * Wraps the server app of the Kilo data folder `data`: refuses authorized calls outside the allowed list while the
 * gate is closed. The store is the one this build opens, from the same environment the store gate reads.
 */
export function transform(
  data: string,
  password: string,
  env: Record<string, string | undefined> = process.env,
): ServerProcess.Transform {
  const machine = { data, store: KiloDatabase.storeFile(env, { data, channel: KiloDatabase.channel }), held: KiloDatabase.held(env) }
  const auth = ServerAuth.Config.of({ password: Option.some(password), username: "opencode" })
  return (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const url = new URL(request.url, "http://localhost")
      if (allowed(request.method, url.pathname)) return yield* app
      const current = state(machine)
      if (current !== "unreadable" && open.has(current)) return yield* app
      if (!(yield* authorizedRequest(request, auth))) return yield* app
      return refusal(machine, current)
    })
}

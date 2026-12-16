import { Effect, Layer } from "effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Bus } from "@opencode/core/bus"
import { EnvironmentHost } from "@opencode/core/environment/host"
import { Environment } from "@opencode/core/environment/index"
import { Flag } from "@opencode/core/flag"
import { Location } from "@opencode/core/location"
import { Pty } from "@opencode/core/pty"
import { ShellSelect } from "@opencode/core/shell/select"
import { KiloTerminalActivityRpc } from "@opencode/schema/kilocode/terminal-activity"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import type { observe } from "./observer"
import { createScreenWriter } from "./writer"

// Entries are owned by PTY subscriptions, including when there are no display sockets. The RPC only reads them.
const entries = new Map<
  string,
  { pid: number; detect: boolean; location: Location.Ref; observer: ReturnType<typeof observe> }
>()
let timer: ReturnType<typeof setTimeout> | undefined
let delay = 1_000

function schedule() {
  if (timer || ![...entries.values()].some((entry) => entry.detect)) return
  timer = setTimeout(async () => {
    try {
      const snapshot = [...entries.values()].filter((entry) => entry.detect)
      if (snapshot.length > 0) {
        const { sampleForeground } = await import("./foreground")
        const probe = await sampleForeground(snapshot.map((entry) => entry.pid))
        if (probe.kind === "ready") {
          delay = 1_000
          for (const entry of snapshot) entry.observer.foreground(probe.jobs.get(entry.pid) ?? null)
        } else {
          probeFailed(probe.kind)
        }
      }
    } catch (error) {
      probeFailed(error)
    } finally {
      timer = undefined
      schedule()
    }
  }, delay)
  timer.unref()
}

function probeFailed(reason: unknown) {
  if (delay === 1_000) console.warn("Terminal activity foreground probe failed; retrying with backoff", reason)
  delay = Math.min(delay * 2, 60_000)
  for (const entry of entries.values()) if (entry.detect) entry.observer.foreground(undefined)
}

async function createScreen(size?: { cols: number; rows: number }) {
  const { Terminal } = await import("@xterm/headless")
  return new Terminal({ ...dimensions(size), scrollback: 0, allowProposedApi: true })
}

function dimensions(size?: { cols: number; rows: number }) {
  return { cols: Math.min(500, size?.cols ?? 80), rows: Math.min(300, size?.rows ?? 24) }
}

export const terminalActivityPty = Pty.node.replace(
  makeLocationNode({
    service: Pty.Service,
    layer: Layer.effect(
      Pty.Service,
      Effect.gen(function* () {
        const pty = yield* Pty.Service
        const flags = yield* Flag.Service
        const location = yield* Location.Service
        const screens = new Map<string, (size: { cols: number; rows: number }) => void>()
        return {
          ...pty,
          create: (input) =>
            Effect.gen(function* () {
              const info = yield* pty.create(input)
              if (input.env?.KILO_TERMINAL_ACTIVITY !== "1") return info
              yield* Effect.gen(function* () {
                const enabled = yield* flags.enabled("terminal_agent_activity")
                const { nativeForeground } = yield* Effect.promise(() => import("./foreground"))
                const detect = enabled && nativeForeground
                const { observe } = yield* Effect.promise(() => import("./observer"))
                const terminal = detect ? yield* Effect.promise(() => createScreen(input.size)) : undefined
                const writer = terminal && createScreenWriter(terminal)
                let attached: Pty.Attachment | undefined
                let closed = false
                const close = () => {
                  if (closed) return
                  closed = true
                  attached?.detach()
                  entries.delete(info.id)
                  screens.delete(info.id)
                  writer?.dispose()
                  terminal?.dispose()
                }
                yield* Effect.gen(function* () {
                  const observer = observe(
                    terminal,
                    enabled ? (detect && delay === 1_000 ? "foreground" : "reports") : "kilo",
                    Date.now,
                    writer?.ready,
                  )
                  const write = (chunk: string) => {
                    observer.writeReports(chunk)
                    writer?.write(chunk)
                  }
                  attached = yield* pty.attach(info.id, {
                    onData: (chunk) => {
                      try {
                        write(chunk)
                      } catch {
                        close()
                      }
                    },
                    onEnd: close,
                  })
                  entries.set(info.id, { pid: info.pid, detect, location, observer })
                  if (terminal)
                    screens.set(info.id, (next) => {
                      const size = dimensions(next)
                      terminal.resize(size.cols, size.rows)
                    })
                  write(attached.replay)
                  attached.activate()
                  schedule()
                }).pipe(
                  Effect.uninterruptible,
                  Effect.onError(() => Effect.sync(close)),
                )
              }).pipe(Effect.catchCause(() => Effect.void))
              return info
            }),
          update: (id, input) =>
            pty.update(id, input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (input.size) screens.get(id)?.(input.size)
                }),
              ),
            ),
        }
      }),
    ).pipe(Layer.provide(Pty.layer)),
    deps: [Bus.node, Environment.node, EnvironmentHost.node, Location.node, ShellSelect.node, Flag.node],
  }),
)

export const KiloTerminalActivityPlugin = define({
  id: "kilocode.terminal-activity",
  effect: (ctx) =>
    ctx.rpc
      .register(KiloTerminalActivityRpc.Definition, {
        snapshot: ({ ids }) =>
          Effect.sync(() =>
            Object.fromEntries(
              ids.flatMap((id) => {
                const entry = entries.get(id)
                if (
                  entry?.location.directory !== ctx.location.directory ||
                  entry.location.workspaceID !== ctx.location.workspaceID
                )
                  return []
                const state = entry.observer.state()
                return state !== "idle" ? [[id, state]] : []
              }),
            ),
          ),
      })
      .pipe(Effect.orDie, Effect.asVoid),
})

import fs from "fs/promises"
import os from "os"
import { Effect, FileSystem, Layer } from "effect" // kilocode_change
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Global } from "@opencode-ai/core/global"
// kilocode_change start - controlled filesystem for the Windows handoff regression
import path from "path"
import { NodeFileSystem } from "@effect/platform-node"
import { systemError } from "effect/PlatformError"
import { filesystem } from "@opencode-ai/core/effect/app-node-platform"
import { Hash } from "@opencode-ai/core/util/hash"
// kilocode_change end

type Msg = {
  key: string
  dir: string
  holdMs?: number
  ready?: string
  active?: string
  done?: string
  handoff?: "visible" | "absent" // kilocode_change
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

const msg: Msg = JSON.parse(process.argv[2])

const testGlobal = Global.layerWith({
  home: os.homedir(),
  data: os.tmpdir(),
  cache: os.tmpdir(),
  config: os.tmpdir(),
  state: os.tmpdir(),
  bin: os.tmpdir(),
  log: os.tmpdir(),
})

// kilocode_change start - force two real probe results around scripted EPERMs
function control(handoff: NonNullable<Msg["handoff"]>) {
  const target = path.join(msg.dir, Hash.fast(msg.key) + ".lock")
  const denied = systemError({
    _tag: "Unknown",
    module: "FileSystem",
    method: "makeDirectory",
    pathOrDescriptor: target,
    cause: Object.assign(new Error("EPERM: controlled mkdir denial"), { code: "EPERM" }),
  })
  const trace: string[] = []
  let attempts = 0
  const layer = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (disk) =>
      FileSystem.FileSystem.of({
        ...disk,
        makeDirectory: (file, opts) =>
          Effect.suspend(() => {
            if (file !== target) return disk.makeDirectory(file, opts)
            trace.push("mkdir")
            if (++attempts <= 2) return Effect.fail(denied)
            if (handoff === "absent") return Effect.die(new Error("Unexpected third mkdir"))
            return disk.makeDirectory(file, opts)
          }),
        stat: (file) =>
          Effect.gen(function* () {
            if (file !== target) return yield* disk.stat(file)
            trace.push("stat")
            if (attempts !== 2 || handoff === "absent") return yield* disk.stat(file)
            yield* disk.makeDirectory(file)
            const remove = disk.remove(file, { recursive: true }).pipe(Effect.orDie)
            return yield* disk.stat(file).pipe(Effect.ensuring(remove))
          }),
      }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer))
  return { trace, layer }
}

const probe = msg.handoff ? control(msg.handoff) : undefined
const testLayer = AppNodeBuilder.build(
  EffectFlock.node,
  probe
    ? [
        [Global.node, testGlobal],
        [filesystem, probe.layer],
      ]
    : [[Global.node, testGlobal]],
)
// kilocode_change end

async function job() {
  if (msg.ready) await fs.writeFile(msg.ready, String(process.pid))
  if (msg.active) await fs.writeFile(msg.active, String(process.pid), { flag: "wx" })

  try {
    if (msg.holdMs && msg.holdMs > 0) await sleep(msg.holdMs)
    if (msg.done) await fs.appendFile(msg.done, "1\n")
  } finally {
    if (msg.active) await fs.rm(msg.active, { force: true })
  }
}

// kilocode_change - the isolated subprocess is the only observer of this override
if (probe) Object.defineProperty(process, "platform", { value: "win32" }) // kilocode_change

await Effect.runPromise(
  Effect.gen(function* () {
    const flock = yield* EffectFlock.Service
    yield* flock.withLock(
      Effect.promise(() => job()),
      msg.key,
      msg.dir,
    )
  }).pipe(Effect.provide(testLayer)),
).catch((err) => {
  // kilocode_change start - include nested filesystem causes and let stderr flush
  console.error(err)
  process.exitCode = 1
  // kilocode_change end
})
if (probe) console.log(probe.trace.join(" ")) // kilocode_change

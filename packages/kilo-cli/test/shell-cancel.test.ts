import { expect } from "bun:test"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Job } from "@opencode/core/job"
import { Location } from "@opencode/core/location"
import { Shell } from "@opencode/core/shell"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Deferred, Effect, Fiber } from "effect"
import { tempGlobalLayer } from "../../core/test/fixture/global"
import { tempLocationLayer } from "../../core/test/fixture/location"
import { testEffect } from "../../core/test/lib/effect"
import { KiloHost } from "../src/host"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Shell.node, Job.node]), [
    ...KiloHost.overrides,
    Location.node.replace(tempLocationLayer),
    Global.node.replace(tempGlobalLayer),
    Config.node.replace(Config.testLayer()),
  ]),
)

it.live("removing a running shell cancels its background job before discarding output", () =>
  Effect.gen(function* () {
    const shell = yield* Shell.Service
    const jobs = yield* Job.Service
    const info = yield* shell.create({ command: `bun -e "setTimeout(() => {}, 30000)"`, timeout: 0 })
    yield* jobs.start({
      id: info.id,
      type: "shell",
      background: true,
      run: shell.wait(info.id).pipe(Effect.as("finished")),
      cancel: shell.stop(info.id, "killed").pipe(Effect.ignore),
    })

    yield* shell.remove(info.id)
    expect((yield* jobs.wait({ id: info.id })).info?.status).toBe("cancelled")
    expect(yield* shell.get(info.id).pipe(Effect.flip)).toBeInstanceOf(Shell.NotFoundError)
  }),
)

it.live("removing an exited shell preserves output its job has not read yet", () =>
  Effect.gen(function* () {
    const shell = yield* Shell.Service
    const jobs = yield* Job.Service
    const info = yield* shell.create({ command: "echo finished", timeout: 0 })
    const read = yield* Deferred.make<void>()
    yield* jobs.start({
      id: info.id,
      type: "shell",
      background: true,
      run: Deferred.await(read).pipe(
        Effect.andThen(shell.result(info)),
        Effect.map((result) => result.capture?.output.trim() ?? ""),
      ),
    })
    yield* shell.wait(info.id)
    const removal = yield* shell.remove(info.id).pipe(Effect.forkChild({ startImmediately: true }))
    yield* Deferred.succeed(read, undefined)
    yield* Fiber.join(removal)
    expect((yield* jobs.wait({ id: info.id })).info).toMatchObject({ status: "completed", output: "finished" })
    expect(yield* shell.get(info.id).pipe(Effect.flip)).toBeInstanceOf(Shell.NotFoundError)
  }),
)

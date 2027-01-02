// kilocode_change - new file
import fs from "node:fs"
import { Effect } from "effect"
import { AppRuntime } from "../../../src/effect/app-runtime"
import { Config } from "../../../src/config/config"
import { InstanceStore } from "../../../src/project/instance-store"
import { InstanceRef } from "../../../src/effect/instance-ref"

const directory = process.cwd()
const { store, ctx } = await AppRuntime.runPromise(
  InstanceStore.Service.use((store) => store.load({ directory }).pipe(Effect.map((ctx) => ({ store, ctx })))),
)
const load = () =>
  AppRuntime.runPromise(Config.Service.use((svc) => svc.get()).pipe(Effect.provideService(InstanceRef, ctx)))
const invalidate = () =>
  AppRuntime.runPromise(Config.Service.use((svc) => svc.invalidate()).pipe(Effect.provideService(InstanceRef, ctx)))
const result: Record<string, unknown> = {}
try {
  const first = await load()
  result.first = first.username ?? null
  result.envAfterFirst = process.env.KILO_CONFIG_CONTENT_FILE ?? null
  try {
    fs.fstatSync(3)
    result.fd3 = "open"
  } catch (error) {
    result.fd3 =
      error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : String(error)
  }
  await invalidate()
  const second = await load()
  result.second = second.username ?? null
  result.envAfterSecond = process.env.KILO_CONFIG_CONTENT_FILE ?? null
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await AppRuntime.runPromise(store.dispose(ctx))
}
await AppRuntime.dispose()
process.stdout.write(JSON.stringify(result))

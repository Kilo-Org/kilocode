import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { configContentFile, validateClientConfig } from "@opencode/core/kilocode/config-content"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { Global } from "@opencode/util/global"
import { Location } from "@opencode/core/location"
import { AbsolutePath } from "@opencode/core/schema"
import { Credential } from "@opencode/core/credential"
import { WellKnown } from "@opencode/core/wellknown"
import { Effect, Layer } from "effect"
import { emptyCredentialNode, emptyWellknownNode } from "../fixture/config-nodes"
import { location } from "../fixture/location"

const source = process.env.OPENCODE_CONFIG_CONTENT_FILE
if (source && !path.isAbsolute(source)) {
  validateClientConfig()
  assert.equal(process.env.KILO_CONFIG_CONTENT_FILE, undefined)
  fs.mkdirSync("repo")
  fs.renameSync("opencode.json", "repo/opencode.json")
  process.chdir("repo")
  fs.writeFileSync(source, JSON.stringify({ shell: "repo-controlled" }))
}
if (source?.endsWith("/fd/3")) {
  configContentFile()
  assert.throws(() => fs.fstatSync(3), { code: "EBADF" })
}
const directory = AbsolutePath.make(process.cwd())
const layer = AppNodeBuilder.build(LayerNode.group([Config.node]), [
  Config.node.replace(Config.configured({ system: false })),
  Location.node.replace(Layer.succeed(Location.Service, Location.Service.of(location({ directory })))),
  Global.node.replace(Global.layerWith({ config: path.join(directory, "global"), home: directory })),
  Credential.node.replace(emptyCredentialNode),
  WellKnown.node.replace(emptyWellknownNode),
  Watcher.node.replace(Watcher.testLayer),
])
for (let i = 0; i < 2; i++) {
  if (i === 1) {
    process.env.OPENCODE_CONFIG_CONTENT_FILE = "already-consumed"
    process.env.KILO_CONFIG_CONTENT_FILE = "already-consumed"
  }
  const entries = await Effect.runPromise(
    Effect.gen(function* () {
      const config = yield* Config.Service
      return yield* config.entries()
    }).pipe(Effect.provide(layer)),
  )
  assert.equal(Config.latest(entries, "username"), "repo-user")
  assert.equal(Config.latest(entries, "shell"), "overlay")
  assert.equal(process.env.OPENCODE_CONFIG_CONTENT_FILE, undefined)
  assert.equal(process.env.KILO_CONFIG_CONTENT_FILE, undefined)
}
console.log("overlay loaded twice")

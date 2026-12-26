// kilocode_change - new file

import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer, Option } from "effect"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Config } from "../../src/config/config"
import { Auth } from "../../src/auth"
import { Account } from "../../src/account/account"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Npm } from "@opencode-ai/core/npm"
import { provideTestInstance } from "../fixture/fixture"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { HttpClient } from "effect/unstable/http"
import { tmpdir } from "../fixture/fixture"
import { LayerNodePlatform } from "@opencode-ai/core/effect/app-node-platform"

const infra = AppNodeBuilder.build(CrossSpawnSpawner.node).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)

const emptyAccount = Layer.mock(Account.Service)({
  active: () => Effect.succeed(Option.none()),
  activeOrg: () => Effect.succeed(Option.none()),
})

const emptyAuth = Layer.mock(Auth.Service)({
  all: () => Effect.succeed({}),
})

const noopNpm = Layer.mock(Npm.Service)({
  install: () => Effect.void,
  add: () => Effect.die("not implemented"),
  which: () => Effect.succeed(undefined),
})

const unexpectedHttp = HttpClient.make((request) =>
  Effect.die(`unexpected http request: ${request.method} ${request.url}`),
)

const layer = AppNodeBuilder.build(Config.node, [
  [Auth.node, emptyAuth],
  [Account.node, emptyAccount],
  [Npm.node, noopNpm],
  [LayerNodePlatform.httpClient, Layer.succeed(HttpClient.HttpClient, unexpectedHttp)],
]).pipe(Layer.provideMerge(infra))

const load = () => Effect.runPromise(Config.Service.use((svc) => svc.get()).pipe(Effect.scoped, Effect.provide(layer)))

test(".kilocodeignore at the repository root applies to a session started in a subfolder", async () => {
  await using tmp = await tmpdir({ git: true })
  const sub = path.join(tmp.path, "secret", "sub")
  await fs.mkdir(sub, { recursive: true })
  await fs.writeFile(path.join(tmp.path, ".kilocodeignore"), "secret/\n")

  for (const directory of [tmp.path, sub]) {
    await provideTestInstance({
      directory,
      fn: async () => {
        const config = await load()
        expect(config.permission?.read).toMatchObject({ "secret/*": "deny" })
        expect(config.permission?.edit).toMatchObject({ "secret/*": "deny" })
      },
    })
  }
})

test(".kilocodeignore is read from the session directory outside a git repository", async () => {
  await using tmp = await tmpdir()
  await fs.writeFile(path.join(tmp.path, ".kilocodeignore"), "secret/\n")

  await provideTestInstance({
    directory: tmp.path,
    fn: async () => {
      const config = await load()
      expect(config.permission?.read).toMatchObject({ "secret/*": "deny" })
    },
  })
})

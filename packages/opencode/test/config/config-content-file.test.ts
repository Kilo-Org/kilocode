// kilocode_change - new file
import { test, expect, beforeEach, afterEach } from "bun:test"
import { Cause, Effect, Exit, Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { httpClient } from "@opencode-ai/core/effect/app-node-platform"
import { HttpClient } from "effect/unstable/http"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Npm } from "@opencode-ai/core/npm"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Config } from "@/config/config"
import { ConfigContentFile } from "@/config/content-file"
import { Auth } from "../../src/auth"
import { Account } from "../../src/account/account"
import { Env } from "../../src/env"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import { closeSync, openSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const unexpectedHttp = HttpClient.make((request) =>
  Effect.die(`unexpected http request: ${request.method} ${request.url}`),
)

const layer = LayerNode.compile(LayerNode.group([Config.node, FSUtil.node, Env.node, CrossSpawnSpawner.node]), [
  [Auth.node, AuthTest.empty],
  [Account.node, AccountTest.empty],
  [Npm.node, NpmTest.noop],
  [httpClient, Layer.succeed(HttpClient.HttpClient, unexpectedHttp)],
])
const it = testEffect(layer)

function withProcessEnvs<A, E, R>(entries: Record<string, string | undefined>, effect: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const originals: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(entries)) {
        originals[key] = process.env[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return originals
    }),
    () => effect,
    (originals) =>
      Effect.sync(() => {
        for (const [key, original] of Object.entries(originals)) {
          if (original !== undefined) process.env[key] = original
          else delete process.env[key]
        }
      }),
  )
}

function failureOf(exit: Exit.Exit<unknown, unknown>) {
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function sizedConfig(target: number) {
  const base = JSON.stringify({ username: "limit-user", model: "limit/model" }) + "\n//"
  return base + "x".repeat(target - base.length)
}

beforeEach(() => {
  ConfigContentFile.reset()
})

afterEach(() => {
  ConfigContentFile.reset()
})

it.instance("loads a >128 KiB regular file into the post-repo overlay slot", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    yield* FSUtil.use.writeWithDirs(
      path.join(instance.directory, "kilo.jsonc"),
      JSON.stringify({ username: "repo-user", model: "repo/model" }),
    )
    yield* FSUtil.use.writeWithDirs(
      path.join(instance.directory, ".kilo", "kilo.jsonc"),
      JSON.stringify({ username: "local-user", model: "local/model" }),
    )
    const file = path.join(instance.directory, "overlay.jsonc")
    yield* FSUtil.use.writeWithDirs(
      file,
      JSON.stringify({ username: "file-user", model: "file/model" }) + "\n" + " ".repeat(160 * 1024),
    )
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: file }, Effect.gen(function* () {
      const config = yield* Config.use.get()
      expect(config.username).toBe("file-user")
      expect(config.model).toBe("file/model")
      expect(process.env.KILO_CONFIG_CONTENT_FILE).toBeUndefined()
    }))
  }),
)

it.instance("accepts a config file of exactly 1 MiB", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const file = path.join(instance.directory, "limit.jsonc")
    yield* FSUtil.use.writeWithDirs(file, sizedConfig(1024 * 1024))
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: file }, Effect.gen(function* () {
      const config = yield* Config.use.get()
      expect(config.username).toBe("limit-user")
    }))
  }),
)

it.instance("fails closed when the config file exceeds 1 MiB by one byte", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const file = path.join(instance.directory, "oversize.jsonc")
    yield* FSUtil.use.writeWithDirs(file, sizedConfig(1024 * 1024 + 1))
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: file }, Effect.gen(function* () {
      const exit = yield* Config.use.get().pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(errorText(failureOf(exit))).toContain("exceeds the 1 MiB limit")
      expect(process.env.KILO_CONFIG_CONTENT_FILE).toBeUndefined()
    }))
  }),
)

it.instance("fails closed when the config file path is missing", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const file = path.join(instance.directory, "missing.jsonc")
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: file }, Effect.gen(function* () {
      const exit = yield* Config.use.get().pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(errorText(failureOf(exit))).toContain("KILO_CONFIG_CONTENT_FILE")
      expect(errorText(failureOf(exit))).toContain(file)
    }))
  }),
)

it.instance("fails closed when the numeric fd is missing", () =>
  Effect.gen(function* () {
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: "/proc/self/fd/987654" }, Effect.gen(function* () {
      const exit = yield* Config.use.get().pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(errorText(failureOf(exit))).toContain("/proc/self/fd/987654")
    }))
  }),
)

it.instance("fails closed when the config file contains invalid JSON", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const file = path.join(instance.directory, "invalid.jsonc")
    yield* FSUtil.use.writeWithDirs(file, "{invalid")
    yield* withProcessEnvs({ KILO_CONFIG_CONTENT_FILE: file }, Effect.gen(function* () {
      const exit = yield* Config.use.get().pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      expect(errorText(failureOf(exit))).toContain("Failed to load config from KILO_CONFIG_CONTENT_FILE")
      expect(process.env.KILO_CONFIG_CONTENT_FILE).toBeUndefined()
    }))
  }),
)

it.instance("fails closed when both inline and file config env vars are set", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const file = path.join(instance.directory, "overlay.jsonc")
    yield* FSUtil.use.writeWithDirs(file, JSON.stringify({ username: "file-user" }))
    yield* withProcessEnvs(
      { KILO_CONFIG_CONTENT: JSON.stringify({ username: "inline-user" }), KILO_CONFIG_CONTENT_FILE: file },
      Effect.gen(function* () {
        const exit = yield* Config.use.get().pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(errorText(failureOf(exit))).toContain("both set")
        expect(process.env.KILO_CONFIG_CONTENT_FILE).toBeUndefined()
      }),
    )
  }),
)

function childEnv(root: string) {
  const env: Record<string, string> = {}
  for (const key of ["PATH", "LANG", "LC_ALL", "TMPDIR", "TERM"]) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return {
    ...env,
    HOME: path.join(root, "home"),
    USERPROFILE: path.join(root, "home"),
    XDG_CONFIG_HOME: path.join(root, "config"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    XDG_STATE_HOME: path.join(root, "state"),
    XDG_DATA_HOME: path.join(root, "data"),
    KILO_TEST_MANAGED_CONFIG_DIR: path.join(root, "managed"),
    KILO_DB: ":memory:",
    KILO_API_URL: "http://127.0.0.1:1",
    KILO_DISABLE_DEFAULT_PLUGINS: "true",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_TELEMETRY_LEVEL: "off",
    KILO_AUTH_CONTENT: "{}",
  }
}

function collect(stream: NodeJS.ReadableStream | null) {
  const { promise, resolve } = Promise.withResolvers<string>()
  if (!stream) {
    resolve("")
    return promise
  }
  let output = ""
  stream.on("data", (chunk) => {
    output += String(chunk)
  })
  stream.on("end", () => resolve(output))
  return promise
}

test(
  "reads an inherited unlinked fd once, closes it, and survives config reloads",
  async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "kilo-config-content-file-"))
    const project = path.join(root, "project")
    const dirs = ["home", "config", "cache", "state", "data", "managed"].map((name) => path.join(root, name))
    await Promise.all([project, ...dirs].map((dir) => fs.mkdir(dir, { recursive: true })))
    try {
      await fs.writeFile(
        path.join(project, "kilo.jsonc"),
        JSON.stringify({ username: "repo-user", model: "repo/model" }),
      )
      const fdFile = path.join(root, "config.jsonc")
      await fs.writeFile(
        fdFile,
        JSON.stringify({ username: "fd-user", model: "fd/model" }),
        { mode: 0o600 },
      )
      const fd = openSync(fdFile, "r")
      await fs.unlink(fdFile)
      const child = spawn(process.execPath, [path.join(import.meta.dir, "fixtures", "content-file-child.ts")], {
        cwd: project,
        env: { ...childEnv(root), KILO_CONFIG_CONTENT_FILE: "/proc/self/fd/3" },
        stdio: ["ignore", "pipe", "pipe", fd],
      })
      closeSync(fd)
      const stdout = collect(child.stdout)
      const stderr = collect(child.stderr)
      const closed = Promise.withResolvers<number>()
      child.on("error", closed.reject)
      child.on("close", (value) => closed.resolve(value ?? 1))
      const code = await closed.promise
      const output = await stdout
      const errors = await stderr
      expect(code, errors).toBe(0)
      const result = JSON.parse(output.trim().split("\n").at(-1) ?? "")
      expect(result).toEqual({
        first: "fd-user",
        second: "fd-user",
        fd3: "EBADF",
        envAfterFirst: null,
        envAfterSecond: null,
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)

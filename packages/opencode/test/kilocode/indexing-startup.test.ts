import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { $ } from "bun"
import { Effect } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { CodeIndexManager } from "@kilocode/kilo-indexing/engine"
import { EmbeddingProblem } from "@kilocode/kilo-indexing/embedding-problem"
import { normalizeIndexingStatus } from "@kilocode/kilo-indexing/status"
import type { Config } from "../../src/config/config"
import { GlobalBus } from "../../src/bus/global"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { Global } from "@opencode-ai/core/global"
import { message } from "@opencode-ai/core/kilocode/fff"
import { WorkspaceContext } from "../../src/control-plane/workspace-context"
import { KiloIndexing, IndexingModelError } from "../../src/kilocode/indexing"
import * as LocalAccount from "../../src/kilocode/account/local"
import { fileCredentials } from "../../src/kilocode/account/file"
import { serveAccount } from "../../src/kilocode/account/serve"
import { accountStoreVersion, withAccountStore } from "../../src/kilocode/account/store"
import { client } from "../../src/kilocode/account/uts"
import { indexingWarningKey } from "../../src/kilocode/indexing-warning"
import { IndexingWorker } from "../../src/kilocode/indexing-worker-client"
import { provideTestInstance, withTestInstance } from "../fixture/fixture"
import { Server } from "../../src/server/server"
import * as Log from "@opencode-ai/core/util/log"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"

Log.init({ print: false })

const fetch = global.fetch

const cfg: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    enabled: true,
    provider: "ollama",
    vectorStore: "qdrant",
    ollama: {
      baseUrl: "http://127.0.0.1:1",
    },
  },
}

const unset: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    provider: "ollama",
    vectorStore: "qdrant",
    ollama: {
      baseUrl: "http://127.0.0.1:1",
    },
  },
}
const inactive: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    enabled: false,
    provider: "ollama",
    vectorStore: "qdrant",
  },
}
const kilo: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    enabled: true,
    vectorStore: "qdrant",
  },
}
const implicitOpenAi: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    enabled: true,
    vectorStore: "qdrant",
    openai: {
      apiKey: "openai-token",
    },
  },
}
const staleKilo: Partial<Config.Info> = {
  plugin: ["@kilocode/kilo-indexing"],
  indexing: {
    enabled: true,
    provider: "kilo",
    model: "custom/model",
    dimension: 2048,
    vectorStore: "qdrant",
  },
}
const configDir = process.env["KILO_CONFIG_DIR"]
const disabled = process.env["KILO_DISABLE_CODEBASE_INDEXING"]
const platform = process.env["KILO_PLATFORM"]
const error = new Error("test indexing initialization failed")

function managedAccount() {
  const read = spyOn(serveAccount, "read").mockResolvedValue({
    state: { state: "signed_in", version: "fixture-version", displayName: "Fixture" },
    profile: { email: "fixture@example.invalid", name: null },
  })
  return () => read.mockRestore()
}

function embeddings(respond: (url: URL) => Response) {
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.pathname.endsWith("/embedding-models")) return respond(url)
      return fetch(input, init)
    },
    { preconnect: fetch.preconnect },
  )
}

function inline(directory: string, root: string, hooks: IndexingWorker.Hooks): IndexingWorker.Driver {
  const manager = new CodeIndexManager(directory, root)
  const progress = manager.onProgressUpdate.on(() => hooks.status(normalizeIndexingStatus(manager)))
  const telemetry = manager.onTelemetry.on(hooks.telemetry)

  return {
    async init(input) {
      await manager.initialize(input)
      return normalizeIndexingStatus(manager)
    },
    search: (query, directoryPrefix) => manager.searchIndex(query, directoryPrefix),
    async dispose() {
      progress.dispose()
      telemetry.dispose()
      await manager.dispose()
    },
  }
}

async function wait(
  read: () => Promise<KiloIndexing.Status>,
  state: KiloIndexing.Status["state"],
  timeout = 1_000,
  message?: string,
) {
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    const status = await read()
    if (status.state === state && (!message || status.message.includes(message))) return status
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`indexing did not reach ${state}`)
}

async function called(init: ReturnType<typeof spyOn<CodeIndexManager, "initialize">>) {
  for (const _ of Array.from({ length: 100 })) {
    if (init.mock.calls.length > 0) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("indexing initialization did not start")
}

beforeEach(() => {
  process.env["KILO_PLATFORM"] = "cli"
  IndexingWorker.override(inline)
})

afterEach(async () => {
  IndexingWorker.override()
  if (configDir === undefined) delete process.env["KILO_CONFIG_DIR"]
  else process.env["KILO_CONFIG_DIR"] = configDir
  if (disabled === undefined) delete process.env["KILO_DISABLE_CODEBASE_INDEXING"]
  else process.env["KILO_DISABLE_CODEBASE_INDEXING"] = disabled
  if (platform === undefined) delete process.env["KILO_PLATFORM"]
  else process.env["KILO_PLATFORM"] = platform
  global.fetch = fetch
  await disposeAllInstances()
})

describe("indexing model catalog", () => {
  test("stays local and refuses the managed model catalog on a passwordless server", async () => {
    await using tmp = await tmpdir({
      git: true,
      init: async (dir) => {
        const global = path.join(dir, "global")
        const project = path.join(dir, "project")
        await fs.mkdir(path.join(project, ".kilo"), { recursive: true })
        await fs.mkdir(global, { recursive: true })
        await Bun.write(path.join(global, "kilo.jsonc"), "{}")
        await Bun.write(
          path.join(project, ".kilo", "kilo.jsonc"),
          JSON.stringify({ indexing: { kilo: { baseUrl: "http://127.0.0.1:4567" } } }),
        )
        return { global, project }
      },
    })
    process.env["KILO_CONFIG_DIR"] = tmp.extra.global
    const calls: string[] = []
    global.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        calls.push(input instanceof Request ? input.url : String(input))
        return new Response(null, { status: 404 })
      },
      { preconnect: fetch.preconnect },
    )

    const response = await Server.Default().app.request("/indexing/models", {
      headers: { "x-kilo-directory": tmp.extra.project },
    })

    expect(response.status).toBe(401)
    expect(calls.some((url) => url.includes("embedding-models") || url.includes("127.0.0.1:4567"))).toBe(false)
  })
})

describe("indexing startup degradation", () => {
  test("keeps server routes alive when indexing initialization fails", async () => {
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockRejectedValue(error)

    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      const app = Server.Default().app

      const config = await app.request("/config", {
        headers: {
          "x-kilo-directory": tmp.path,
        },
      })
      expect(config.status).toBe(200)

      const body = await wait(async () => {
        const status = await app.request("/indexing/status", {
          headers: {
            "x-kilo-directory": tmp.path,
          },
        })
        expect(status.status).toBe(200)
        return status.json()
      }, "Error")

      expect(body).toMatchObject({
        state: "Error",
      })
      expect(body.message).toContain("Failed to initialize: test indexing initialization failed")
    } finally {
      init.mockRestore()
    }
  })

  test("retains and deduplicates indexing warnings for TUI replay", async () => {
    const warning = {
      code: "qdrant.version-incompatible" as const,
      message:
        "Client version 1.17.0 is incompatible with server version 1.14.1. Set checkCompatibility=false to skip version check.",
    }
    const events: (typeof warning)[] = []
    const workspaces: (string | undefined)[] = []
    let emit: IndexingWorker.Hooks["warning"] | undefined

    IndexingWorker.override((_directory, _root, hooks) => {
      emit = hooks.warning
      return {
        async init() {
          hooks.log({ level: "warn", message: warning.message })
          hooks.warning(warning)
          hooks.warning(warning)
          return {
            state: "Standby",
            message: "Indexing paused.",
            processedFiles: 0,
            totalFiles: 0,
            percent: 0,
          }
        },
        async search() {
          return []
        },
        async dispose() {},
      }
    })

    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const on = (data: {
      directory?: string
      workspace?: string
      payload?: { type?: string; properties?: typeof warning }
    }) => {
      if (data.directory !== tmp.path) return
      if (data.payload?.type !== KiloIndexing.Warning.type) return
      if (data.payload.properties) events.push(data.payload.properties)
      workspaces.push(data.workspace)
    }
    GlobalBus.on("event", on)

    try {
      const workspace = WorkspaceV2.ID.make("wrk_indexing_warning")
      await WorkspaceContext.provide({
        workspaceID: workspace,
        fn: () =>
          withTestInstance({
            directory: tmp.path,
            fn: () => KiloIndexing.current(),
          }),
      })
      const app = Server.Default().app

      const list = await (async () => {
        for (const _ of Array.from({ length: 100 })) {
          const response = await app.request("/indexing/warnings", {
            headers: {
              "x-kilo-directory": tmp.path,
            },
          })
          expect(response.status).toBe(200)
          const body = (await response.json()) as (typeof warning)[]
          if (body.length > 0) return body
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        throw new Error("indexing warning was not retained")
      })()
      for (const _ of Array.from({ length: 100 })) {
        if (events.length > 0 && events.length === workspaces.length) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }

      expect(list).toEqual([warning])
      expect(events.length).toBeGreaterThan(0)
      expect(events.every((item) => indexingWarningKey(item) === indexingWarningKey(warning))).toBe(true)
      expect(workspaces.every((item) => item === undefined || item === workspace)).toBe(true)

      const offset = events.length
      const second = WorkspaceV2.ID.make("wrk_indexing_warning_second")
      await WorkspaceContext.provide({
        workspaceID: second,
        fn: () =>
          withTestInstance({
            directory: tmp.path,
            fn: () => KiloIndexing.warnings(),
          }),
      })
      const next = { ...warning, message: `${warning.message} Again.` }
      emit?.(next)
      for (const _ of Array.from({ length: 100 })) {
        if (workspaces.slice(offset).includes(workspace) && workspaces.slice(offset).includes(second)) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }

      const scoped = workspaces.slice(offset)
      expect(events.slice(offset).every((item) => indexingWarningKey(item) === indexingWarningKey(next))).toBe(true)
      expect(scoped.includes(workspace)).toBe(true)
      expect(scoped.includes(second)).toBe(true)
      expect(scoped.every((item) => item === undefined || item === workspace || item === second)).toBe(true)
    } finally {
      GlobalBus.off("event", on)
    }
  })

  test("coalesces burst indexing progress publications", async () => {
    const complete: KiloIndexing.Status = {
      state: "Complete",
      message: "Index up-to-date.",
      processedFiles: 50,
      totalFiles: 50,
      percent: 100,
    }
    IndexingWorker.override((_directory, _root, hooks) => ({
      async init() {
        for (const processedFiles of Array.from({ length: 50 }, (_, index) => index + 1)) {
          hooks.status({
            state: "In Progress",
            message: `Indexed ${processedFiles} / 50 files.`,
            processedFiles,
            totalFiles: 50,
            percent: processedFiles * 2,
          })
        }
        return complete
      },
      async search() {
        return []
      },
      async dispose() {},
    }))

    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const events: KiloIndexing.Status[] = []
    const on = (data: {
      directory?: string
      payload?: { type?: string; properties?: { status?: KiloIndexing.Status } }
    }) => {
      if (data.directory !== tmp.path) return
      if (data.payload?.type !== KiloIndexing.Event.type) return
      if (data.payload.properties?.status) events.push(data.payload.properties.status)
    }
    GlobalBus.on("event", on)

    try {
      await withTestInstance({
        directory: tmp.path,
        fn: async () => expect(await wait(() => KiloIndexing.current(), "Complete")).toEqual(complete),
      })
      await new Promise((resolve) => setTimeout(resolve, 150))

      const progress = events.filter((status) => status.state === "In Progress")
      expect(progress.length).toBeLessThanOrEqual(2)
      expect(progress.filter((status) => status.processedFiles > 0)).toHaveLength(1)
      expect(events.filter((status) => status.state === "Complete")).toEqual([complete])
    } finally {
      GlobalBus.off("event", on)
    }
  })

  test("reports routes as in progress while initialization is in flight", async () => {
    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const gate = Promise.withResolvers<{ requiresRestart: boolean }>()
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockImplementation(() => gate.promise)

    try {
      const app = Server.Default().app

      const config = await app.request("/config", {
        headers: {
          "x-kilo-directory": tmp.path,
        },
      })
      expect(config.status).toBe(200)

      const status = await app.request("/indexing/consent", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-kilo-directory": tmp.path,
        },
        body: JSON.stringify({ enabled: true }),
      })
      expect(status.status).toBe(200)
      await called(init)

      const body = await status.json()
      expect(body).toMatchObject({
        state: "In Progress",
        message: "Indexing is initializing.",
      })
    } finally {
      gate.resolve({ requiresRestart: false })
      init.mockRestore()
    }
  })

  test("does not publish initialized status after in-flight startup is disposed", async () => {
    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const gate = Promise.withResolvers<{ requiresRestart: boolean }>()
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockImplementation(() => gate.promise)
    const events: KiloIndexing.Status[] = []
    const on = (data: {
      directory?: string
      payload?: { type?: string; properties?: { status?: KiloIndexing.Status } }
    }) => {
      if (data.directory !== tmp.path) return
      if (data.payload?.type !== KiloIndexing.Event.type) return
      if (data.payload.properties?.status) events.push(data.payload.properties.status)
    }
    GlobalBus.on("event", on)

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          await called(init)
          expect((await KiloIndexing.current()).state).toBe("In Progress")
        },
      })

      await disposeAllInstances()
      gate.resolve({ requiresRestart: false })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(events.some((status) => status.state === "Complete" || status.state === "Standby")).toBe(false)
    } finally {
      GlobalBus.off("event", on)
      gate.resolve({ requiresRestart: false })
      init.mockRestore()
    }
  })

  test("keeps degraded indexing queryable but releases its failed engine", async () => {
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockRejectedValue(error)
    const dispose = spyOn(CodeIndexManager.prototype, "dispose")

    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          const status = await wait(() => KiloIndexing.current(), "Error")

          expect(status.state).toBe("Error")
          expect(status.message).toContain("Failed to initialize: test indexing initialization failed")
          expect(await KiloIndexing.available()).toBe(false)
          expect(KiloIndexing.ready()).toBe(false)
          expect(await KiloIndexing.search("boot failure")).toEqual([])
          expect(dispose).toHaveBeenCalledTimes(1)
        },
      })
    } finally {
      dispose.mockRestore()
      init.mockRestore()
    }
  })

  test("reports not ready while initialization is in flight", async () => {
    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const gate = Promise.withResolvers<{ requiresRestart: boolean }>()
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockImplementation(() => gate.promise)

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          await called(init)

          expect(init).toHaveBeenCalled()
          expect(KiloIndexing.ready()).toBe(false)
          expect(await KiloIndexing.available()).toBe(false)
          const search = KiloIndexing.search("boot failure")
          const pending = await Promise.race([search.then(() => false), Promise.resolve(true)])
          expect(pending).toBe(true)
          gate.resolve({ requiresRestart: false })
          expect(await search).toEqual([])
        },
      })
    } finally {
      gate.resolve({ requiresRestart: false })
      init.mockRestore()
    }
  })

  test("stays disabled when indexing enablement is unset", async () => {
    await using tmp = await tmpdir({ git: true, config: unset })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    const init = spyOn(CodeIndexManager.prototype, "initialize")

    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const status = await wait(() => KiloIndexing.current(), "Disabled")

        expect(status).toMatchObject({
          state: "Disabled",
          message: "Indexing disabled.",
        })
        expect(await KiloIndexing.available()).toBe(false)
        expect(KiloIndexing.ready()).toBe(false)
        expect(await KiloIndexing.search("disabled")).toEqual([])
        expect(init).not.toHaveBeenCalled()
      },
    })
  })

  test("warns for home/root workspaces and aliases without allocating an indexing worker", async () => {
    const created: string[] = []
    IndexingWorker.override((directory) => {
      created.push(directory)
      throw new Error("unsafe workspaces must not allocate an indexing worker")
    })

    await using tmp = await tmpdir()
    const app = Server.Default().app
    for (const target of [path.parse(process.cwd()).root, Global.Path.home]) {
      const link = path.join(tmp.path, target === Global.Path.home ? "home" : "root")
      await fs.symlink(target, link, process.platform === "win32" ? "junction" : "dir")
      for (const directory of [target, link]) {
        await provideTestInstance({
          directory,
          fn: async () => {
            expect(await KiloIndexing.current()).toMatchObject({ state: "Disabled", message })
            expect(await KiloIndexing.available()).toBe(false)
            expect(KiloIndexing.ready()).toBe(false)
            expect(await KiloIndexing.search("filesystem root")).toEqual([])
            const warnings = await app.request("/config/warnings", { headers: { "x-kilo-directory": directory } })
            expect(warnings.status).toBe(200)
            expect(await warnings.json()).toContainEqual(expect.objectContaining({ message }))
            expect(created).toEqual([])
          },
        })
      }
    }
    const warnings = await app.request("/config/warnings", { headers: { "x-kilo-directory": tmp.path } })
    expect(warnings.status).toBe(200)
    expect(await warnings.json()).not.toContainEqual(expect.objectContaining({ message }))
  })

  test.each([false, true])("handles removed directories with no-workspace flag %s", async (disabled) => {
    await using tmp = await tmpdir({ config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    delete process.env["KILO_DISABLE_CODEBASE_INDEXING"]
    if (disabled) process.env["KILO_DISABLE_CODEBASE_INDEXING"] = "vscode-no-workspace"
    const directory = path.join(tmp.path, "project")
    await fs.mkdir(directory)
    const created: string[] = []
    IndexingWorker.override((directory) => {
      created.push(directory)
      throw new Error("removed workspaces must not start an indexing worker")
    })

    await provideTestInstance({
      directory,
      fn: async () => {
        await fs.rmdir(directory)
        await KiloIndexing.init()
        const status = await KiloIndexing.current()
        expect(await KiloIndexing.available()).toBe(false)
        expect(KiloIndexing.ready()).toBe(false)
        expect(await KiloIndexing.search("removed workspace")).toEqual([])
        expect(created).toEqual([])
        if (disabled) {
          expect(status).toMatchObject({
            state: "Disabled",
            message: "Codebase indexing is disabled because no workspace folder is open in VS Code.",
          })
          return
        }
        expect(status.state).toBe("Error")
        expect(status.message).toContain("Failed to initialize:")
        expect(status.message).toContain("ENOENT")
      },
    })
  })

  test("does not validate the indexing model when indexing is disabled", async () => {
    embeddings(() =>
      Response.json({
        defaultModel: "mistralai/mistral-embed-2312",
        models: [
          { id: "mistralai/mistral-embed-2312", name: "Mistral Embed 2312", dimension: 1024, scoreThreshold: 0.35 },
        ],
        aliases: {},
      }),
    )
    const logger = Log.create({ service: "kilocode-indexing" })
    const warn = spyOn(logger, "warn")
    const restore = managedAccount()

    const config: Partial<Config.Info> = {
      ...staleKilo,
      indexing: { ...staleKilo.indexing, enabled: false, model: "removed/model" },
    }
    await using tmp = await tmpdir({ git: true, config })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          const status = await wait(() => KiloIndexing.current(), "Disabled")
          expect(status.state).toBe("Disabled")
          const modelErr = warn.mock.calls.find((call) => IndexingModelError.isInstance(call[1]?.err))?.[1]?.err
          expect(modelErr).toBeUndefined()
        },
      })
    } finally {
      restore()
      warn.mockRestore()
    }
  })

  test("disabled indexing does not resolve the Kilo model catalog", async () => {
    const fetchSpy = spyOn(globalThis, "fetch")
    const restore = managedAccount()

    const config: Partial<Config.Info> = {
      ...staleKilo,
      indexing: {
        ...staleKilo.indexing,
        enabled: false,
        model: "removed/model",
        kilo: { baseUrl: "not a url" },
      },
    }
    await using tmp = await tmpdir({ git: true, config })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          const status = await wait(() => KiloIndexing.current(), "Disabled")
          expect(status.state).toBe("Disabled")
          expect(fetchSpy).not.toHaveBeenCalled()
        },
      })
    } finally {
      restore()
      fetchSpy.mockRestore()
    }
  })

  test("does not allocate an engine when indexing configuration is disabled", async () => {
    const created: string[] = []
    IndexingWorker.override((directory, root, hooks) => {
      created.push(directory)
      return inline(directory, root, hooks)
    })

    await using tmp = await tmpdir({ git: true, config: inactive })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    await provideTestInstance({
      directory: tmp.path,
      fn: async () => {
        const status = await wait(() => KiloIndexing.current(), "Disabled")

        expect(status).toMatchObject({
          state: "Disabled",
          message: "Indexing disabled.",
        })
        expect(await KiloIndexing.available()).toBe(false)
        expect(KiloIndexing.ready()).toBe(false)
        expect(await KiloIndexing.search("disabled")).toEqual([])
        expect(created).toEqual([])
      },
    })
  })

  test("requires explicit VS Code consent even when repository config enables indexing", async () => {
    const created: string[] = []
    IndexingWorker.override((directory) => {
      created.push(directory)
      return inline(directory, "/index", {
        status() {},
        telemetry() {},
        warning() {},
        log() {},
        failure() {},
      })
    })

    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    process.env["KILO_PLATFORM"] = "vscode"

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.setConsent(false)),
        fn: async () => {
          const status = await KiloIndexing.current()
          expect(status.state).toBe("Disabled")
          expect(status.message).toContain("enable it for this project")
          expect(created).toEqual([])
        },
      })
    } finally {
      process.env["KILO_PLATFORM"] = "cli"
    }
  })

  test("shares consent across linked worktrees and revokes every project worker", async () => {
    const created: string[] = []
    const disposed: string[] = []
    IndexingWorker.override((directory) => {
      created.push(directory)
      return {
        async init() {
          return {
            state: "Standby",
            message: "Indexing paused.",
            processedFiles: 0,
            totalFiles: 0,
            percent: 0,
          }
        },
        async search() {
          return []
        },
        async dispose() {
          disposed.push(directory)
        },
      }
    })

    await using tmp = await tmpdir({ git: true, config: cfg })
    const worktree = path.join(path.dirname(tmp.path), `indexing-worktree-${Date.now()}`)
    await $`git worktree add --quiet -b indexing-consent-${Date.now()} ${worktree} HEAD`.cwd(tmp.path)
    process.env["KILO_CONFIG_DIR"] = tmp.path
    process.env["KILO_PLATFORM"] = "vscode"

    try {
      await withTestInstance({
        directory: tmp.path,
        fn: async () => {
          await KiloIndexing.setConsent(true)
          await wait(() => KiloIndexing.current(), "Standby")
        },
      })
      await withTestInstance({
        directory: worktree,
        fn: async () => expect((await wait(() => KiloIndexing.current(), "Standby")).state).toBe("Standby"),
      })
      expect(new Set(created)).toEqual(new Set([tmp.path, worktree]))

      await withTestInstance({
        directory: tmp.path,
        fn: () => KiloIndexing.setConsent(false),
      })

      expect(new Set(disposed)).toEqual(new Set([tmp.path, worktree]))
      await withTestInstance({
        directory: worktree,
        fn: async () => expect((await KiloIndexing.current()).state).toBe("Disabled"),
      })
    } finally {
      process.env["KILO_PLATFORM"] = "cli"
      await $`git worktree remove --force ${worktree}`.cwd(tmp.path).quiet()
    }
  }, 15_000)

  test("a real worker recovers from deadlines and throttling, but never repeats a refused or retired dispatch", async () => {
    const model = "mistralai/mistral-embed-2312"
    const scope = "kilo-gateway:inference"
    const audience = "kilo-gateway"
    const grants = ["first", "second"].map((sub) => {
      const sid = randomUUID()
      return {
        sid,
        sub,
        refresh:
          "kilo_rt_" +
          Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
          randomBytes(32).toString("base64url"),
        key: generateKeyPairSync("ec", { namedCurve: "prime256v1" })
          .privateKey.export({ type: "pkcs8", format: "der" })
          .toString("base64url"),
      }
    })
    const minted: number[] = []
    const delivered: {
      version: string
      authorized: boolean
      organization: boolean
      model: string
      input: string
      at: number
    }[] = []
    let version: string | undefined
    const bearers = new Map<string, string>()
    const headersReceived = Promise.withResolvers<void>()
    const releaseBody = Promise.withResolvers<void>()
    const catalogExpired = Promise.withResolvers<void>()
    const sample = [
      "export function sample(rawName: string) {",
      "  const name = rawName.trim()",
      "  if (name.length === 0) throw new Error('Missing name')",
      "  return { name, greeting: 'Hello ' + name }",
      "}",
    ].join("\n")
    const preparationExpired = Promise.withResolvers<void>()
    let scalePreparation = false
    let firstCatalog = true
    let scanRequests = 0
    const concurrentScan = Promise.withResolvers<void>()
    const firstThrottle = Promise.withResolvers<void>()
    const scanDeadlines: number[] = []
    const second = Promise.withResolvers<void>()
    using peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/token") {
          minted.push(performance.now())
          const fields = new URLSearchParams(await request.text())
          const grant = grants.find((item) => item.refresh === fields.get("refresh_token"))
          if (!grant) return new Response(null, { status: 400 })
          if (fields.get("scope") !== scope || fields.get("resource") !== "urn:kilo:service:kilo-gateway")
            return new Response(null, { status: 400 })
          if (minted.length === 1)
            return Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "1" } })
          const subject = grant.sub
          const claims = {
            iss: url.origin,
            aud: audience,
            scope,
            env: "development",
            client_id: "kilo-cli",
            sub: grant.sub,
            sid: grant.sid,
            exp: Math.floor(Date.now() / 1_000) + 60,
            jti: randomUUID(),
          }
          const access = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".fixture"
          bearers.set(subject, "Bearer " + access)
          const token = { access_token: access, expires_in: 60, token_type: "Bearer", scope }
          return Response.json({ ...token, issued_tokens: [{ ...token, audience }] })
        }
        if (url.pathname === "/api/v1/embedding-models") {
          if (firstCatalog) {
            firstCatalog = false
            await catalogExpired.promise
          }
          return Response.json({
            defaultModel: model,
            models: [{ id: model, name: "Mistral", dimension: 2, scoreThreshold: 0 }],
            aliases: {},
          })
        }
        if (request.method === "POST" && url.pathname === "/api/v1/embeddings") {
          const body: { model: string; input: string[] } = await request.json()
          const input = body.input.join(" ")
          const bearer = version && bearers.get(version)
          const authorized = !!bearer && request.headers.get("Authorization") === bearer
          delivered.push({
            version: version ?? "none",
            authorized,
            organization: request.headers.has("X-KiloCode-OrganizationId"),
            model: body.model,
            input,
            at: performance.now(),
          })
          if (!authorized) return new Response(null, { status: 401 })
          if (version === "second") second.resolve()
          if (input.includes("function sample") && ++scanRequests <= 2) {
            const first = scanRequests === 1
            if (first) {
              await concurrentScan.promise
            } else {
              concurrentScan.resolve()
              await firstThrottle.promise
              // Stagger the real responses by more than the one-second account poll, without letting the first deadline pass.
              await Bun.sleep(2_500)
            }
            const seconds = first ? 5 : 4
            scanDeadlines.push(performance.now() + seconds * 1_000)
            return new Response(null, { status: 429, headers: { "Retry-After": String(seconds) } })
          }
          if (input.includes("throttled search"))
            return new Response(null, { status: 429, headers: { "Retry-After": "2" } })
          if (input.includes("refused search")) return new Response(null, { status: 403 })
          const data = {
            data: body.input.map((text) => ({
              embedding: text.includes("function ") ? [0.25, 0.25] : [0.25, 0.2],
            })),
          }
          if (input.includes("slow receiver")) await preparationExpired.promise
          if (input.includes("held body")) {
            const bytes = new TextEncoder()
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes.encode(" "))
                },
                async pull(controller) {
                  await releaseBody.promise
                  controller.enqueue(bytes.encode(JSON.stringify(data)))
                  controller.close()
                },
              }),
            )
          }
          return Response.json(data)
        }
        return new Response(null, { status: 404 })
      },
    })
    const env = {
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: peer.url.origin,
      KILO_CLI_UTS_DEV_GATEWAY: peer.url.origin + "/api/v1",
      KILO_LANCEDB_PATH: Bun.resolveSync(
        "@lancedb/lancedb",
        fileURLToPath(new URL("../../../kilo-indexing/package.json", import.meta.url)),
      ),
    }
    const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const)
    Object.assign(process.env, env)
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      if (ms === 25_000 && scalePreparation) return realTimeout(100)
      if (ms !== 10_000 || !firstCatalog) return realTimeout(ms)
      const signal = realTimeout(150)
      signal.addEventListener("abort", () => catalogExpired.resolve(), { once: true })
      return signal
    })
    const oauth = client("development")
    const revision = spyOn(serveAccount, "revision").mockImplementation(() => version ?? "signed-out")
    const read = spyOn(serveAccount, "read").mockImplementation(async () =>
      version === undefined
        ? { state: { state: "signed_out" } }
        : {
            state: { state: "signed_in", version, displayName: "Fixture" },
            profile: { email: "fixture@example.invalid", name: null },
          },
    )
    const send = spyOn(serveAccount, "gateway").mockImplementation(async (owner, endpoint, init, dispatchSignal) => {
      const grant = grants.find((item) => item.sub === owner)
      if (!grant) throw new Error("test worker used an unknown account")
      if (typeof init.body === "string" && init.body.includes("slow receiver")) {
        init.signal?.addEventListener("abort", () => preparationExpired.resolve(), { once: true })
      }
      const response = await oauth.gateway(
        grant,
        endpoint,
        init,
        init.signal ?? AbortSignal.timeout(5_000),
        () => {
          if (version !== owner) throw new Error("test worker used the retired account")
        },
        dispatchSignal,
      )
      if (response.status === 429 && scanDeadlines.length === 1) firstThrottle.resolve()
      if (typeof init.body === "string" && init.body.includes("held body")) headersReceived.resolve()
      return response
    })
    IndexingWorker.override()
    try {
      await using tmp = await tmpdir({
        git: true,
        config: {
          ...kilo,
          indexing: {
            ...kilo.indexing,
            vectorStore: "lancedb",
            embeddingBatchSize: 1,
            kilo: { baseUrl: "http://127.0.0.1:1/api/gateway", organizationId: "retired-org" },
          },
        },
      })
      await Bun.write(path.join(tmp.path, "sample.ts"), sample)
      await Bun.write(path.join(tmp.path, "another.ts"), sample.replace("function sample(", "function sampleOther("))
      process.env.KILO_CONFIG_DIR = tmp.path
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          expect(await KiloIndexing.current()).toMatchObject({
            state: "Disabled",
            message: expect.stringContaining("kilo account login"),
          })
          expect(delivered).toEqual([])
          version = "first"
          const deadline = await wait(() => KiloIndexing.current(), "Error", 4_000)
          expect(deadline.message).toContain("timed out")
          await wait(() => KiloIndexing.current(), "Error", 4_000, "temporarily limiting requests")
          await wait(() => KiloIndexing.current(), "Complete", 12_000)
          expect(minted[1] - minted[0]).toBeGreaterThanOrEqual(950)
          expect(delivered.filter(({ input }) => input.includes("function sample"))).toHaveLength(4)
          const validations = delivered.filter(({ input }) => input === "test")
          expect(validations).toHaveLength(2)
          expect(scanDeadlines).toHaveLength(2)
          expect(scanDeadlines[1]).toBeGreaterThan(scanDeadlines[0])
          expect(validations[1].at).toBeGreaterThanOrEqual(scanDeadlines[1])
          expect(delivered[0]).toMatchObject({
            input: "test",
            version: "first",
            authorized: true,
            organization: false,
            model,
          })
          scalePreparation = true
          const matches = await KiloIndexing.search("slow receiver")
          expect(matches.some((item) => item.payload?.filePath?.endsWith("sample.ts"))).toBe(true)
          scalePreparation = false
          const throttled = await KiloIndexing.search("throttled search").catch((err: unknown) => err)
          expect(throttled).toBeInstanceOf(EmbeddingProblem)
          expect(throttled).toMatchObject({ retryAfterSeconds: 2 })
          await wait(() => KiloIndexing.current(), "Complete", 5_000)
          await expect(KiloIndexing.search("refused search")).rejects.toThrow("kilo account logout")
          expect((await KiloIndexing.current()).message).toContain("kilo account logout")
          expect(delivered.filter(({ input }) => input.includes("refused search"))).toHaveLength(1)
          const count = delivered.length
          await expect(KiloIndexing.search("blocked after refusal")).rejects.toThrow("kilo account logout")
          expect(delivered).toHaveLength(count)

          version = "second"
          await second.promise
          await wait(() => KiloIndexing.current(), "Complete", 4_000)
          expect(delivered).toContainEqual(
            expect.objectContaining({ version: "second", authorized: true, organization: false, model }),
          )
          const held = KiloIndexing.search("held body").catch((err: unknown) => err)
          await headersReceived.promise
          version = undefined
          releaseBody.resolve()
          const retired = await held
          expect(retired).toBeInstanceOf(EmbeddingProblem)
          expect(retired).toMatchObject({ message: expect.stringContaining("kilo account logout") })
          expect((await wait(() => KiloIndexing.current(), "Disabled", 4_000)).message).toContain("kilo account login")
          expect(await KiloIndexing.search("after logout")).toEqual([])
        },
      })
    } finally {
      concurrentScan.resolve()
      firstThrottle.resolve()
      releaseBody.resolve()
      catalogExpired.resolve()
      preparationExpired.resolve()
      timeout.mockRestore()
      read.mockRestore()
      revision.mockRestore()
      send.mockRestore()
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, 25_000)

  test("blocks locally supplied embedding credentials under the selected UTS organization policy", async () => {
    const org = randomUUID()
    const policy = `/api/organizations/${org}/policy/permission`
    const token = "fixture-policy-access"
    const requests: { path: string; authorization: string | null }[] = []
    using peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname
        const authorization = request.headers.get("authorization")
        requests.push({ path, authorization })
        if (path !== policy || authorization !== `Bearer ${token}`) return new Response(null, { status: 403 })
        return Response.json(
          {
            schema_version: 2,
            organization_id: org,
            revision: 1,
            max_age_seconds: 300,
            managed: true,
            policy: { client_configuration: { disable_client_byok: true } },
          },
          { headers: { etag: '"indexing-policy"' } },
        )
      },
    })
    await using tmp = await tmpdir({
      config: {
        ...kilo,
        indexing: {
          ...kilo.indexing,
          provider: "openai-compatible",
          model: "fixture-embedding",
          dimension: 2,
          "openai-compatible": { baseUrl: peer.url.href, apiKey: "fixture-local-key" },
        },
      },
    })
    process.env.KILO_CONFIG_DIR = tmp.path
    const dir = path.join(tmp.path, "account")
    const credentials = fileCredentials(dir)
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const grant = () => {
      const sid = randomUUID()
      const refresh =
        "kilo_rt_" +
        Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
        randomBytes(32).toString("base64url")
      return { sid, sub: "test/indexing", key, refresh }
    }
    const selected = { ...grant(), org }
    const oauth = client("development")
    oauth.policy = async (grant) => {
      expect(grant).toEqual(selected)
      return { access: token, expiresAt: Date.now() + 60_000, origin: peer.url.origin }
    }
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(selected.sub)
        await store.write({ phase: "active", grant: grant(), policy: selected })
      },
      credentials,
    )

    const version = spyOn(LocalAccount, "localAccountVersion").mockImplementation(() =>
      accountStoreVersion(dir, "development"),
    )
    const read = spyOn(LocalAccount, "localAccount").mockImplementation((run) =>
      withAccountStore(dir, "development", (store) => run(store, oauth), credentials),
    )
    IndexingWorker.override()
    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          expect(await KiloIndexing.search("test query")).toEqual([])
          expect(await KiloIndexing.current()).toMatchObject({
            state: "Error",
            message: expect.stringContaining(
              "This organization does not allow locally supplied inference credentials.",
            ),
          })
          expect(requests).toEqual([{ path: policy, authorization: `Bearer ${token}` }])
        },
      })
    } finally {
      read.mockRestore()
      version.mockRestore()
    }
  }, 15_000)

  test("a KILO_API_KEY run indexes with the key, never the saved login", async () => {
    const key = "kilo_pat_SECRETsecretSECRETsecretKW4w"
    const model = "mistralai/mistral-embed-2312"
    const hits: { path: string; auth: string | null }[] = []
    const slow = 300
    using peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        hits.push({ path: url.pathname, auth: request.headers.get("Authorization") })
        // A credential proxy enforces the bearer on every route, including the model list.
        if (request.headers.get("Authorization") !== `Bearer ${key}`) return new Response(null, { status: 401 })
        if (url.pathname === "/api/v1/embedding-models")
          return Response.json({
            defaultModel: model,
            models: [{ id: model, name: "Mistral", dimension: 2, scoreThreshold: 0 }],
            aliases: {},
          })
        if (request.method === "POST" && url.pathname === "/api/v1/embeddings") {
          // Longer than the 25 s preparation deadline: the request timeout, not the preparation one, must apply.
          if (slow) await Bun.sleep(slow)
          const body: { input: string[] } = await request.json()
          return Response.json({ data: body.input.map(() => ({ embedding: [0.25, 0.25] })) })
        }
        return new Response(null, { status: 404 })
      },
    })
    const env = {
      KILO_API_KEY: key,
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_GATEWAY: peer.url.origin + "/api/v1",
      KILO_LANCEDB_PATH: Bun.resolveSync(
        "@lancedb/lancedb",
        fileURLToPath(new URL("../../../kilo-indexing/package.json", import.meta.url)),
      ),
    }
    const previous = Object.entries(env).map(([name]) => [name, process.env[name]] as const)
    Object.assign(process.env, env)
    // Shrink the 25 s preparation deadline so a 300 ms batch would exceed it if it stayed attached.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => realTimeout(ms === 25_000 ? 100 : ms))
    // Call-through spies: the saved login must not be read or spent while the key is set.
    const read = spyOn(serveAccount, "read")
    const gateway = spyOn(serveAccount, "gateway")
    IndexingWorker.override()
    try {
      await using tmp = await tmpdir({
        git: true,
        config: { ...kilo, indexing: { ...kilo.indexing, vectorStore: "lancedb", embeddingBatchSize: 1 } },
      })
      await Bun.write(path.join(tmp.path, "sample.ts"), "export function sample() {\n  return 'hello'\n}\n")
      process.env.KILO_CONFIG_DIR = tmp.path
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          await wait(() => KiloIndexing.current(), "Complete", 12_000)
          const embeddings = hits.filter((hit) => hit.path === "/api/v1/embeddings")
          expect(embeddings.length).toBeGreaterThan(0)
          for (const hit of embeddings) expect(hit.auth).toBe(`Bearer ${key}`)
          expect(read).not.toHaveBeenCalled()
          expect(gateway).not.toHaveBeenCalled()
        },
      })
    } finally {
      timeout.mockRestore()
      read.mockRestore()
      gateway.mockRestore()
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  }, 20_000)

  test("a refused KILO_API_KEY disables indexing once instead of restarting every second", async () => {
    const prior = process.env.KILO_API_KEY
    process.env.KILO_API_KEY = "sk-not-a-kilo-key-1234"
    const read = spyOn(serveAccount, "read")
    await using tmp = await tmpdir({ git: true, config: kilo })
    process.env.KILO_CONFIG_DIR = tmp.path
    const published: KiloIndexing.Status[] = []
    const on = (data: {
      directory?: string
      payload?: { type?: string; properties?: { status?: KiloIndexing.Status } }
    }) => {
      if (data.directory !== tmp.path || data.payload?.type !== KiloIndexing.Event.type) return
      if (data.payload.properties?.status) published.push(data.payload.properties.status)
    }
    GlobalBus.on("event", on)
    try {
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          const status = await wait(() => KiloIndexing.current(), "Disabled", 2_000)
          expect(status.message).toContain("KILO_API_KEY is not a Kilo personal access token")
          const settled = published.length
          // Three account-check ticks: a restart on each would publish a fresh status every time.
          await Bun.sleep(3_200)
          expect(published.length).toBe(settled)
          expect(read).not.toHaveBeenCalled()
        },
      })
    } finally {
      GlobalBus.off("event", on)
      read.mockRestore()
      if (prior === undefined) delete process.env.KILO_API_KEY
      else process.env.KILO_API_KEY = prior
    }
  }, 15_000)

  test("asks an inactive managed account to log out before logging in", async () => {
    const read = spyOn(serveAccount, "read").mockResolvedValue({ state: { state: "failed", reason: "inactive" } })
    const gateway = spyOn(serveAccount, "gateway")
    await using tmp = await tmpdir({ git: true, config: kilo })
    process.env.KILO_CONFIG_DIR = tmp.path
    try {
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          const status = await KiloIndexing.current()
          expect(status.state).toBe("Error")
          expect(status.message).toContain("kilo account logout")
          expect(status.message).toContain("kilo account login")
          expect(gateway).not.toHaveBeenCalled()
        },
      })
    } finally {
      gateway.mockRestore()
      read.mockRestore()
    }
  })

  test("reports an error for an unsupported explicit Kilo model instead of falling back", async () => {
    embeddings(() =>
      Response.json({
        defaultModel: "mistralai/mistral-embed-2312",
        models: [
          { id: "mistralai/mistral-embed-2312", name: "Mistral Embed 2312", dimension: 1024, scoreThreshold: 0.35 },
        ],
        aliases: {},
      }),
    )
    const logger = Log.create({ service: "kilocode-indexing" })
    const warn = spyOn(logger, "warn")
    const restore = managedAccount()

    await using tmp = await tmpdir({ git: true, config: staleKilo })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          const status = await wait(() => KiloIndexing.current(), "Error")
          expect(status.state).toBe("Error")
          expect(status.message).toBe('Failed to initialize: Invalid indexing.model "custom/model"')
          expect(await KiloIndexing.available()).toBe(false)
          expect(KiloIndexing.ready()).toBe(false)
          expect(await KiloIndexing.search("unsupported model")).toEqual([])

          const err = warn.mock.calls[0]?.[1]?.err
          expect(err).toBeDefined()
          expect(IndexingModelError.isInstance(err)).toBe(true)
          expect(err.data.model).toBe("custom/model")
        },
      })
    } finally {
      restore()
      warn.mockRestore()
    }
  })

  test("passes a valid explicit Kilo model through without error", async () => {
    embeddings(() =>
      Response.json({
        defaultModel: "mistralai/mistral-embed-2312",
        models: [
          { id: "mistralai/mistral-embed-2312", name: "Mistral Embed 2312", dimension: 1024, scoreThreshold: 0.35 },
        ],
        aliases: {},
      }),
    )
    const logger = Log.create({ service: "kilocode-indexing" })
    const warn = spyOn(logger, "warn")
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockResolvedValue({ requiresRestart: false })
    const restore = managedAccount()

    const config: Partial<Config.Info> = {
      ...staleKilo,
      indexing: {
        ...staleKilo.indexing,
        model: "mistralai/mistral-embed-2312",
        kilo: { apiKey: "legacy-fixture", baseUrl: "http://127.0.0.1:1/api/gateway", organizationId: "retired-org" },
      },
    }
    await using tmp = await tmpdir({ git: true, config })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          await called(init)
          expect(init.mock.calls[0]?.[0]).toMatchObject({
            embedderProvider: "kilo",
            modelId: "mistralai/mistral-embed-2312",
            modelDimension: 1024,
            searchMinScore: 0.35,
            kiloApiKey: undefined,
            kiloBaseUrl: undefined,
            kiloOrganizationId: undefined,
          })
          const modelErr = warn.mock.calls.find((call) => IndexingModelError.isInstance(call[1]?.err))?.[1]?.err
          expect(modelErr).toBeUndefined()
          expect((await KiloIndexing.current()).state).not.toBe("Error")
        },
      })
    } finally {
      restore()
      init.mockRestore()
      warn.mockRestore()
    }
  })

  test("uses hosted dimensions for supported Kilo models", async () => {
    embeddings(() =>
      Response.json({
        defaultModel: "mistralai/mistral-embed-2312",
        models: [
          { id: "mistralai/mistral-embed-2312", name: "Mistral Embed 2312", dimension: 1024, scoreThreshold: 0.35 },
          {
            id: "openai/text-embedding-3-small",
            name: "OpenAI Text Embedding 3 Small",
            dimension: 1536,
            scoreThreshold: 0.4,
          },
        ],
        aliases: {},
      }),
    )
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockResolvedValue({ requiresRestart: false })
    const restore = managedAccount()
    const config: Partial<Config.Info> = {
      ...staleKilo,
      indexing: {
        ...staleKilo.indexing,
        model: "openai/text-embedding-3-small",
        dimension: 256,
      },
    }

    await using tmp = await tmpdir({ git: true, config })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          await called(init)
          expect(init.mock.calls[0]?.[0]).toMatchObject({
            embedderProvider: "kilo",
            modelId: "openai/text-embedding-3-small",
            modelDimension: 1536,
          })
        },
      })
    } finally {
      restore()
      init.mockRestore()
    }
  })

  test("does not start indexing when the pinned catalog is unavailable", async () => {
    embeddings(() => new Response(null, { status: 500 }))
    const init = spyOn(CodeIndexManager.prototype, "initialize")
    const restore = managedAccount()
    await using tmp = await tmpdir({ git: true, config: staleKilo })
    process.env.KILO_CONFIG_DIR = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        fn: async () => {
          expect((await KiloIndexing.current()).message).toContain("HTTP 500")
          expect(init).not.toHaveBeenCalled()
        },
      })
    } finally {
      restore()
      init.mockRestore()
    }
  })

  test("does not default to Kilo when an existing provider config is present", async () => {
    const init = spyOn(CodeIndexManager.prototype, "initialize").mockResolvedValue({ requiresRestart: false })
    const restore = managedAccount()

    await using tmp = await tmpdir({ git: true, config: implicitOpenAi })
    process.env["KILO_CONFIG_DIR"] = tmp.path

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          await called(init)
          expect(init.mock.calls[0]?.[0]).toMatchObject({
            embedderProvider: "openai",
            openAiKey: "openai-token",
          })
        },
      })
    } finally {
      restore()
      init.mockRestore()
    }
  })

  test("stays disabled when VS Code starts without a workspace folder", async () => {
    await using tmp = await tmpdir({ git: true, config: cfg })
    process.env["KILO_CONFIG_DIR"] = tmp.path
    process.env["KILO_DISABLE_CODEBASE_INDEXING"] = "vscode-no-workspace"
    const init = spyOn(CodeIndexManager.prototype, "initialize")

    try {
      await provideTestInstance({
        directory: tmp.path,
        init: Effect.promise(() => KiloIndexing.init()),
        fn: async () => {
          const status = await KiloIndexing.current()

          expect(status).toMatchObject({
            state: "Disabled",
            message: "Codebase indexing is disabled because no workspace folder is open in VS Code.",
          })
          expect(await KiloIndexing.available()).toBe(false)
          expect(KiloIndexing.ready()).toBe(false)
          expect(await KiloIndexing.search("no workspace")).toEqual([])
          expect(init).not.toHaveBeenCalled()
        },
      })
    } finally {
      init.mockRestore()
    }
  })
})

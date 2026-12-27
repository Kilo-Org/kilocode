import path from "path"
import fs from "fs/promises"
import { describe, expect } from "bun:test"
import { Effect, Layer, Logger, Schema } from "effect" // kilocode_change - Logger added for configuration diagnostics
import { FastCheck } from "effect/testing"
import { Config } from "@opencode-ai/core/config"
import { ConfigProvider } from "@opencode-ai/core/config/provider"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ConfigMigrateV1 } from "@opencode-ai/core/v1/config/migrate"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { ConfigRecover } from "@opencode-ai/core/config/recover" // kilocode_change - decode a fixture as the loader does
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Location } from "@opencode-ai/core/location"
import { PermissionV2 } from "@opencode-ai/core/permission" // kilocode_change - assert migrated rules against the evaluator
import { Policy } from "@opencode-ai/core/policy"
import { Project } from "@opencode-ai/core/project"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { location } from "../fixture/location"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.empty)

// kilocode_change start - the loader decodes a v1 document before migrating it, so a fixture does the same
function v1(input: unknown) {
  const recovered = ConfigRecover.recover(ConfigV1.Info, input)
  if (recovered.type === "rejected") throw new Error("fixture must decode as a v1 document")
  return ConfigMigrateV1.migrate(recovered.value)
}
// kilocode_change end

function testLayer(
  directory: string,
  globalDirectory = path.join(directory, "global"),
  projectDirectory = directory,
  vcs?: Project.Vcs,
) {
  const locationLayer = Layer.succeed(
    Location.Service,
    Location.Service.of(
      location(
        { directory: AbsolutePath.make(directory) },
        { projectDirectory: AbsolutePath.make(projectDirectory), vcs },
      ),
    ),
  )
  return AppNodeBuilder.build(LayerNode.group([Config.node, Policy.node]), [
    [Location.node, locationLayer],
    [Global.node, Global.layerWith({ config: globalDirectory })],
  ])
}

const provider = {
  api: { type: "native", settings: {} },
  request: {
    headers: {},
    body: {},
  },
  models: {},
}

describe("Config", () => {
  it.effect("returns the latest defined scalar from priority-ordered documents", () =>
    Effect.sync(() => {
      const entries = [
        new Config.Document({ type: "document", info: new Config.Info({ model: "openrouter/openai/gpt-5" }) }),
        new Config.Directory({ type: "directory", path: AbsolutePath.make("/skills") }),
        new Config.Document({ type: "document", info: new Config.Info({}) }),
        new Config.Document({ type: "document", info: new Config.Info({ model: "openrouter/openai/gpt-5.5" }) }),
      ]

      expect(Config.latest(entries, "model")).toBe("openrouter/openai/gpt-5.5")
      expect(Config.latest(entries, "default_agent")).toBeUndefined()
    }),
  )

  it.effect("detects v1 configuration from any v1-only top-level key", () =>
    Effect.sync(() => {
      expect(ConfigMigrateV1.isV1({ snapshot: false })).toBe(true)
      expect(ConfigMigrateV1.isV1({ snapshot: false, agents: {} })).toBe(true)
      expect(ConfigMigrateV1.isV1({ reference: {} })).toBe(true)
      expect(ConfigMigrateV1.isV1({ shell: "/bin/zsh", model: "anthropic/claude" })).toBe(false)
      expect(ConfigMigrateV1.isV1({ references: {} })).toBe(false)
    }),
  )

  it.effect("migrates arbitrary v1 configuration into valid v2 configuration", () =>
    Effect.sync(() => {
      FastCheck.assert(
        FastCheck.property(Schema.toArbitrary(ConfigV1.Info), (info) => {
          Schema.decodeUnknownSync(Config.Info)(ConfigMigrateV1.migrate(info), { errors: "all" })
        }),
        { numRuns: 100 },
      )
    }),
  )

  // kilocode_change start - preserve catalog defaults for omitted limit overrides
  it.effect("migrates partial v1 model limits without filling in omitted limits", () =>
    Effect.sync(() => {
      const info = Schema.decodeUnknownSync(ConfigV1.Info)({
        provider: {
          custom: {
            models: {
              contextOnly: { limit: { context: 131072 } },
              outputOnly: { limit: { output: 0 } },
            },
          },
        },
      })
      const migrated = Schema.decodeUnknownSync(Config.Info)(ConfigMigrateV1.migrate(info))
      const models = migrated.providers?.custom?.models

      expect({ ...models?.contextOnly?.limit }).toStrictEqual({ context: 131072 })
      expect({ ...models?.outputOnly?.limit }).toStrictEqual({ output: 0 })
    }),
  )
  // kilocode_change end

  it.effect("migrates v1 provider setup options into AISDK settings", () =>
    Effect.sync(() => {
      const migrated = ConfigMigrateV1.migrate({
        provider: {
          bedrock: {
            npm: "@ai-sdk/amazon-bedrock",
            options: {
              headers: { "x-test": "1" },
              body: { trace: true },
              region: "us-east-1",
              profile: "dev",
            },
          },
        },
      })

      expect(migrated.providers?.bedrock?.api).toEqual({
        type: "aisdk",
        package: "@ai-sdk/amazon-bedrock",
        settings: { region: "us-east-1", profile: "dev" },
      })
      expect(migrated.providers?.bedrock?.request).toEqual({
        headers: { "x-test": "1" },
        body: { trace: true },
      })
    }),
  )

  // kilocode_change start - request header placement in the v1 migration fallback
  it.effect("places provider-level credentials and headers in request headers", () =>
    Effect.sync(() => {
      const migrated = ConfigMigrateV1.migrate({
        provider: {
          custom: {
            options: { apiKey: "secret", headers: { "x-test": "1" }, region: "eu" },
            models: {
              chat: {
                options: { authToken: "model-token", custom: "value" },
              },
            },
          },
        },
      })

      expect(migrated.providers?.custom?.request).toEqual({
        headers: { "x-test": "1" },
        body: { apiKey: "secret", region: "eu" },
      })
      expect(migrated.providers?.custom?.models?.chat?.request).toEqual({
        headers: { Authorization: "Bearer model-token" },
        body: { custom: "value" },
      })
    }),
  )

  it.effect("places model-level credentials and headers in request headers", () =>
    Effect.sync(() => {
      const migrated = ConfigMigrateV1.migrate({
        provider: {
          custom: {
            npm: "custom-ai-sdk-package",
            options: { apiKey: "secret" },
            models: {
              chat: { options: { apiKey: "model-secret", authToken: "token", custom: "value" } },
              other: { options: { authToken: "token", custom: "value" }, headers: { "x-model": "1" } },
            },
          },
        },
      })

      expect(migrated.providers?.custom?.request).toEqual({ headers: undefined, body: { apiKey: "secret" } })
      expect(migrated.providers?.custom?.models?.chat?.request).toEqual({
        headers: { Authorization: "Bearer token" },
        body: { apiKey: "model-secret", custom: "value" },
      })
      expect(migrated.providers?.custom?.models?.other?.request).toEqual({
        headers: { Authorization: "Bearer token", "x-model": "1" },
        body: { custom: "value" },
      })
    }),
  )
  // kilocode_change end

  // kilocode_change start - a bearer header from authToken is reported alongside the apiKey body option
  it.effect("reports a bearer header alongside the apiKey body option", () =>
    Effect.sync(() => {
      const migrated = ConfigMigrateV1.migrate({
        provider: { custom: { options: { apiKey: "secret", authToken: "token" } } },
      })

      expect(migrated.providers?.custom?.request).toEqual({
        headers: { Authorization: "Bearer token" },
        body: { apiKey: "secret" },
      })
    }),
  )
  // kilocode_change end

  it.effect("migrates v1 command configuration", () =>
    Effect.sync(() => {
      expect(
        ConfigMigrateV1.migrate({
          command: {
            review: {
              template: "Review changes",
              description: "Review code",
              agent: "reviewer",
              model: "anthropic/claude",
              variant: "high",
              subtask: true,
            },
          },
        }).commands,
      ).toEqual({
        review: {
          template: "Review changes",
          description: "Review code",
          agent: "reviewer",
          model: "anthropic/claude",
          variant: "high",
          subtask: true,
        },
      })
    }),
  )

  // kilocode_change start - v1 provider lists migrate into provider.use policies
  it.effect("migrates v1 provider selection into provider use policies", () =>
    Effect.sync(() => {
      expect(ConfigMigrateV1.migrate({ enabled_providers: ["anthropic", "openai"] }).experimental).toEqual({
        policies: [
          { effect: "deny", action: "provider.use", resource: "*" },
          { effect: "allow", action: "provider.use", resource: "anthropic" },
          { effect: "allow", action: "provider.use", resource: "openai" },
        ],
      })
      expect(ConfigMigrateV1.migrate({ disabled_providers: ["google"] }).experimental).toEqual({
        policies: [{ effect: "deny", action: "provider.use", resource: "google" }],
      })
      // An empty allowlist disables every provider, as the v1 filter did.
      expect(ConfigMigrateV1.migrate({ enabled_providers: [] }).experimental).toEqual({
        policies: [{ effect: "deny", action: "provider.use", resource: "*" }],
      })
      // A provider in both lists stays disabled, so the deny statement comes last.
      expect(
        ConfigMigrateV1.migrate({ enabled_providers: ["anthropic", "google"], disabled_providers: ["google"] })
          .experimental,
      ).toEqual({
        policies: [
          { effect: "deny", action: "provider.use", resource: "*" },
          { effect: "allow", action: "provider.use", resource: "anthropic" },
          { effect: "allow", action: "provider.use", resource: "google" },
          { effect: "deny", action: "provider.use", resource: "google" },
        ],
      })
      // The translated restriction wins over an authored policy in the same document.
      expect(
        ConfigMigrateV1.migrate({
          enabled_providers: ["anthropic"],
          experimental: { policies: [{ effect: "allow", action: "provider.use", resource: "openai" }] },
        }).experimental,
      ).toEqual({
        policies: [
          { effect: "allow", action: "provider.use", resource: "openai" },
          { effect: "deny", action: "provider.use", resource: "*" },
          { effect: "allow", action: "provider.use", resource: "anthropic" },
        ],
      })
      expect(ConfigMigrateV1.migrate({}).experimental).toBeUndefined()
    }),
  )
  // kilocode_change end

  // kilocode_change start - v1 write and patch permission keys reach the edit action every write tool asserts
  it.effect("migrates v1 write and patch permission keys to the edit action", () =>
    Effect.sync(() => {
      expect(ConfigMigrateV1.migrate({ permission: { write: "deny" } }).permissions).toEqual([
        { action: "edit", resource: "*", effect: "deny" },
      ])
      expect(ConfigMigrateV1.migrate({ permission: { patch: "ask" } }).permissions).toEqual([
        { action: "edit", resource: "*", effect: "ask" },
      ])

      const write = ConfigMigrateV1.migrate({ permission: { write: "deny" } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "src/index.ts", write).effect).toBe("deny")
      const patch = ConfigMigrateV1.migrate({ permission: { patch: "ask" } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "src/index.ts", patch).effect).toBe("ask")
    }),
  )

  it.effect("migrates v1 tool toggles and permission effects to the same ruleset", () =>
    Effect.sync(() => {
      expect(ConfigMigrateV1.migrate({ permission: { write: "deny" } }).permissions).toEqual(
        ConfigMigrateV1.migrate({ tools: { write: false } }).permissions,
      )
      expect(ConfigMigrateV1.migrate({ permission: { patch: "deny" } }).permissions).toEqual(
        ConfigMigrateV1.migrate({ tools: { patch: false } }).permissions,
      )
    }),
  )

  // The deprecated toggle decides where the permission block maps onto its action.
  it.effect("keeps the v1 tool toggle ahead of a permission key for the same capability", () =>
    Effect.sync(() => {
      const blocked = v1({ tools: { write: false }, permission: { write: "allow" } })
      expect(PermissionV2.evaluate("edit", "src/index.ts", blocked.permissions ?? []).effect).toBe("deny")

      const open = v1({ tools: { write: true }, permission: { write: "deny" } })
      expect(PermissionV2.evaluate("edit", "src/index.ts", open.permissions ?? []).effect).toBe("allow")

      // An agent entry converts its tool toggle into the current spelling, so it decides there too.
      const agent = v1({ agent: { scoped: { tools: { write: false }, permission: { write: "allow" } } } })
      const rules = agent.agents?.scoped?.permissions ?? []
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")

      // The permission block's own current spelling still decides over the toggle.
      const current = v1({ tools: { write: true }, permission: { edit: "deny" } })
      expect(PermissionV2.evaluate("edit", "src/index.ts", current.permissions ?? []).effect).toBe("deny")
    }),
  )

  it.effect("migrates per-resource v1 write and patch permission maps to the edit action", () =>
    Effect.sync(() => {
      const expected = [
        { action: "edit", resource: "*.md", effect: "allow" as const },
        { action: "edit", resource: "*", effect: "deny" as const },
      ]
      expect(ConfigMigrateV1.migrate({ permission: { write: { "*.md": "allow", "*": "deny" } } }).permissions).toEqual(
        expected,
      )
      expect(ConfigMigrateV1.migrate({ permission: { patch: { "*.md": "allow", "*": "deny" } } }).permissions).toEqual(
        expected,
      )

      const rules =
        ConfigMigrateV1.migrate({ permission: { write: { "*": "deny", "*.md": "allow" } } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "README.md", rules).effect).toBe("allow")
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")
      // Rules apply in authored order and the last match wins, so the trailing wildcard denies markdown too.
      const wildcardLast =
        ConfigMigrateV1.migrate({ permission: { write: { "*.md": "allow", "*": "deny" } } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "README.md", wildcardLast).effect).toBe("deny")
    }),
  )

  it.effect("migrates a v1 agent write and patch permission to the edit action", () =>
    Effect.sync(() => {
      const write = ConfigMigrateV1.migrate({ agent: { custom: { permission: { write: "deny" } } } }).agents
      expect(write?.custom?.permissions).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
      const patch = ConfigMigrateV1.migrate({ agent: { custom: { permission: { patch: "ask" } } } }).agents
      expect(patch?.custom?.permissions).toEqual([{ action: "edit", resource: "*", effect: "ask" }])

      const rules = ConfigMigrateV1.migrateAgent({ permission: { write: "deny" } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")
      const ask = ConfigMigrateV1.migrateAgent({ permission: { patch: "ask" } }).permissions ?? []
      expect(PermissionV2.evaluate("edit", "src/index.ts", ask).effect).toBe("ask")
    }),
  )

  // kilocode_change - a document authoring both spellings keeps the current spelling's effect
  it.effect("keeps the authored edit permission ahead of a legacy write permission", () =>
    Effect.sync(() => {
      const rules = ConfigMigrateV1.migrate({ permission: { edit: "deny", write: "allow" } }).permissions ?? []
      expect(rules).toEqual([
        { action: "edit", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
      ])
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")
    }),
  )

  it.effect("keeps an authored edit allow ahead of a legacy write deny", () =>
    Effect.sync(() => {
      const rules = ConfigMigrateV1.migrate({ permission: { edit: "allow", write: "deny" } }).permissions ?? []
      expect(rules).toEqual([
        { action: "edit", resource: "*", effect: "deny" },
        { action: "edit", resource: "*", effect: "allow" },
      ])
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("allow")
    }),
  )

  it.effect("keeps the authored edit permission ahead of a legacy patch permission", () =>
    Effect.sync(() => {
      const rules = ConfigMigrateV1.migrate({ permission: { edit: "deny", patch: "allow" } }).permissions ?? []
      expect(rules).toEqual([
        { action: "edit", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
      ])
      expect(PermissionV2.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")
    }),
  )

  it.effect("keeps the authored agent edit permission ahead of a legacy write permission", () =>
    Effect.sync(() => {
      const agent = ConfigMigrateV1.migrate({
        agent: { mixed: { permission: { edit: "deny", write: "allow" } } },
      }).agents?.mixed
      expect(agent?.permissions).toEqual([
        { action: "edit", resource: "*", effect: "allow" },
        { action: "edit", resource: "*", effect: "deny" },
      ])
      expect(PermissionV2.evaluate("edit", "src/index.ts", agent?.permissions ?? []).effect).toBe("deny")
    }),
  )
  // kilocode_change end

  it.live("returns an empty configuration when directory files do not exist", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const config = yield* Config.Service
          const entries = yield* config.entries()

          expect(entries).toEqual([
            new Config.Directory({ type: "directory", path: AbsolutePath.make(path.join(tmp.path, "global")) }),
          ])
        }).pipe(Effect.provide(testLayer(tmp.path))),
      ),
    ),
  )

  // kilocode_change start
  it.live("skips project configuration when project discovery is disabled", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const project = path.join(tmp.path, "project")
          const global = path.join(tmp.path, "global")
          yield* Effect.promise(async () => {
            await Promise.all([fs.mkdir(project, { recursive: true }), fs.mkdir(global, { recursive: true })])
            await Promise.all([
              fs.writeFile(path.join(project, "kilo.json"), JSON.stringify({ model: "project/model" })),
              fs.writeFile(path.join(global, "kilo.json"), JSON.stringify({ model: "global/model" })),
            ])
          })

          const prior = process.env.KILO_DISABLE_PROJECT_CONFIG
          process.env.KILO_DISABLE_PROJECT_CONFIG = "1"
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (prior === undefined) delete process.env.KILO_DISABLE_PROJECT_CONFIG
              else process.env.KILO_DISABLE_PROJECT_CONFIG = prior
            }),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents.map((document) => document.info.model)).toEqual(["global/model"])
          }).pipe(Effect.provide(testLayer(project, global, project)))
        }),
      ),
    ),
  )
  // kilocode_change end

  it.live("loads opencode JSON and JSONC files from lowest to highest priority", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              fs.writeFile(
                path.join(tmp.path, "opencode.json"),
                JSON.stringify({ $schema: "base", providers: { base: provider } }),
              ),
              fs.writeFile(
                path.join(tmp.path, "opencode.jsonc"),
                `{
                  // Later global files override scalar fields while retaining providers.
                  "$schema": "last",
                  "providers": { "last": ${JSON.stringify(provider)} },
                }`,
              ),
            ]),
          )
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(2)
            expect(documents.map((document) => document.type)).toEqual(["document", "document"])
            expect(documents.map((document) => document.info.$schema)).toEqual(["base", "last"])
            expect(documents[0]).toBeInstanceOf(Config.Document)
            expect(documents[0]?.path).toBe(path.join(tmp.path, "opencode.json"))
            expect(documents[1]?.info.providers?.last).toBeInstanceOf(ConfigProvider.Info)

            yield* Effect.promise(() =>
              fs.writeFile(path.join(tmp.path, "opencode.jsonc"), JSON.stringify({ $schema: "changed" })),
            )
            expect(
              (yield* config.entries())
                .filter((entry) => entry.type === "document")
                .map((document) => document.info.$schema),
            ).toEqual(["base", "last"])
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  // kilocode_change - Kilo keeps loading config.json for released installs (see the names list in config.ts)
  it.live("still loads legacy config.json files", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(path.join(tmp.path, "config.json"), JSON.stringify({ $schema: "legacy" })),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1) // kilocode_change
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("accepts $schema metadata without writing it into config files", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "opencode.json")
          const contents = JSON.stringify({
            shell: "/bin/zsh",
            experimental: { policies: [{ effect: "deny", action: "provider.use", resource: "openai" }] },
            providers: { local: provider },
          })
          yield* Effect.promise(() => fs.writeFile(file, contents))

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents[0]?.info.$schema).toBeUndefined()
            expect(documents[0]?.info.shell).toBe("/bin/zsh")
            expect(documents[0]?.info.experimental?.policies?.[0]).toEqual({
              effect: "deny",
              action: "provider.use",
              resource: "openai",
            })
            expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe(contents)
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("loads supported scalar and resource configuration", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(tmp.path, "opencode.json"),
              JSON.stringify({
                shell: "/bin/bash",
                model: "anthropic/claude",
                default_agent: "reviewer",
                autoupdate: "notify",
                share: "disabled",
                enterprise: { url: "https://share.example.com" },
                username: "test-user",
                permissions: [
                  { action: "bash", resource: "*", effect: "ask" },
                  { action: "bash", resource: "git status", effect: "allow" },
                ],
                agents: {
                  reviewer: {
                    model: "openrouter/openai/gpt-5",
                    variant: "high",
                    request: {
                      headers: { "x-agent": "reviewer" },
                      body: { reasoningEffort: "high" },
                    },
                    description: "Review changes for correctness",
                    system: "Find regressions.",
                    mode: "subagent",
                    hidden: false,
                    color: "warning",
                    steps: 12,
                    disabled: false,
                    permissions: [{ action: "edit", resource: "*", effect: "deny" }],
                  },
                },
                snapshots: false,
                watcher: { ignore: ["node_modules/**", "dist/**", ".git"] },
                formatter: {
                  prettier: { disabled: true },
                  custom: { command: ["custom-fmt", "$FILE"], extensions: [".foo"] },
                },
                lsp: { typescript: { disabled: true }, custom: { command: ["custom-lsp"], extensions: [".foo"] } },
                attachments: {
                  image: { auto_resize: false, max_width: 1200, max_height: 900, max_base64_bytes: 1048576 },
                },
                tool_output: { max_lines: 1000, max_bytes: 32768 },
                mcp: {
                  timeout: { startup: 5000, request: 60000 },
                  servers: {
                    local: {
                      type: "local",
                      command: ["node", "./mcp/server.js"],
                      environment: { API_KEY: "secret" },
                      disabled: false,
                      timeout: { request: 10000 },
                    },
                    remote: {
                      type: "remote",
                      url: "https://mcp.example.com/mcp",
                      headers: { Authorization: "Bearer token" },
                      oauth: { client_id: "client", scope: "read write", callback_port: 19876 },
                      disabled: true,
                      timeout: { startup: 15000 },
                    },
                  },
                },
                compaction: {
                  auto: true,
                  prune: false,
                  keep: { tokens: 2000 },
                  buffer: 10000,
                },
                skills: ["./skills", "~/shared-skills", "https://example.com/.well-known/skills/"],
                instructions: ["CONTRIBUTING.md", ".cursor/rules/*.md", "https://example.com/shared-rules.md"],
                references: {
                  local: { path: "../library" },
                  sdk: { repository: "github.com/example/sdk", branch: "main" },
                  shorthand: "github.com/example/docs",
                },
                plugins: [
                  "opencode-helicone-session",
                  { package: "@my-org/audit-plugin", options: { endpoint: "https://audit.example.com" } },
                ],
              }),
            ),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            expect(documents[0]?.info.shell).toBe("/bin/bash")
            expect(documents[0]?.info.model).toBe("anthropic/claude")
            expect(documents[0]?.info.default_agent).toBe("reviewer")
            expect(documents[0]?.info.autoupdate).toBe("notify")
            expect(documents[0]?.info.share).toBe("disabled")
            expect(documents[0]?.info.enterprise).toEqual({ url: "https://share.example.com" })
            expect(documents[0]?.info.username).toBe("test-user")
            expect(documents[0]?.info.permissions).toEqual([
              { action: "bash", resource: "*", effect: "ask" },
              { action: "bash", resource: "git status", effect: "allow" },
            ])
            const reviewer = documents[0]?.info.agents?.reviewer
            expect(reviewer?.model).toBe("openrouter/openai/gpt-5")
            expect(reviewer?.variant).toBe("high")
            expect(reviewer?.request).toEqual({
              headers: { "x-agent": "reviewer" },
              body: { reasoningEffort: "high" },
            })
            expect(reviewer?.description).toBe("Review changes for correctness")
            expect(reviewer?.system).toBe("Find regressions.")
            expect(reviewer?.mode).toBe("subagent")
            expect(reviewer?.hidden).toBe(false)
            expect(reviewer?.color).toBe("warning")
            expect(reviewer?.steps).toBe(12)
            expect(reviewer?.disabled).toBe(false)
            expect(reviewer?.permissions).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
            expect(documents[0]?.info.snapshots).toBe(false)
            expect(documents[0]?.info.watcher).toEqual({ ignore: ["node_modules/**", "dist/**", ".git"] })
            expect(documents[0]?.info.formatter).toEqual({
              prettier: { disabled: true },
              custom: { command: ["custom-fmt", "$FILE"], extensions: [".foo"] },
            })
            expect(documents[0]?.info.lsp).toEqual({
              typescript: { disabled: true },
              custom: { command: ["custom-lsp"], extensions: [".foo"] },
            })
            expect(documents[0]?.info.attachments).toEqual({
              image: { auto_resize: false, max_width: 1200, max_height: 900, max_base64_bytes: 1048576 },
            })
            expect(documents[0]?.info.tool_output).toEqual({ max_lines: 1000, max_bytes: 32768 })
            expect(documents[0]?.info.mcp).toEqual({
              timeout: { startup: 5000, request: 60000 },
              servers: {
                local: {
                  type: "local",
                  command: ["node", "./mcp/server.js"],
                  environment: { API_KEY: "secret" },
                  disabled: false,
                  timeout: { request: 10000 },
                },
                remote: {
                  type: "remote",
                  url: "https://mcp.example.com/mcp",
                  headers: { Authorization: "Bearer token" },
                  oauth: { client_id: "client", scope: "read write", callback_port: 19876 },
                  disabled: true,
                  timeout: { startup: 15000 },
                },
              },
            })
            expect(documents[0]?.info.compaction).toEqual({
              auto: true,
              prune: false,
              keep: { tokens: 2000 },
              buffer: 10000,
            })
            expect(documents[0]?.info.skills).toEqual([
              "./skills",
              "~/shared-skills",
              "https://example.com/.well-known/skills/",
            ])
            expect(documents[0]?.info.instructions).toEqual([
              "CONTRIBUTING.md",
              ".cursor/rules/*.md",
              "https://example.com/shared-rules.md",
            ])
            expect(documents[0]?.info.references).toEqual({
              local: { path: "../library" },
              sdk: { repository: "github.com/example/sdk", branch: "main" },
              shorthand: "github.com/example/docs",
            })
            expect(documents[0]?.info.plugins).toEqual([
              "opencode-helicone-session",
              { package: "@my-org/audit-plugin", options: { endpoint: "https://audit.example.com" } },
            ])
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("migrates the deprecated reference key into references", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(tmp.path, "opencode.json"),
              JSON.stringify({
                reference: {
                  local: { path: "../library" },
                  sdk: { repository: "github.com/example/sdk", branch: "main" },
                  shorthand: "github.com/example/docs",
                },
              }),
            ),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            expect(documents[0]?.info.references).toEqual({
              local: { path: "../library" },
              sdk: { repository: "github.com/example/sdk", branch: "main" },
              shorthand: "github.com/example/docs",
            })
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("migrates v1 configuration when a v1-only key is present", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(tmp.path, "opencode.json"),
              JSON.stringify({
                shell: "/bin/zsh",
                default_agent: "reviewer",
                snapshot: false,
                autoshare: true,
                permission: {
                  bash: "ask",
                  edit: { "*.md": "allow", "*": "deny" },
                  question: "deny",
                },
                agent: {
                  reviewer: {
                    prompt: "Review changes.",
                    disable: true,
                    temperature: 0.2,
                    permission: { read: "allow" },
                  },
                },
                plugin: [
                  "opencode-helicone-session",
                  ["@my-org/audit-plugin", { endpoint: "https://audit.example.com" }],
                ],
                skills: { paths: ["./skills"], urls: ["https://example.com/.well-known/skills/"] },
                references: {
                  docs: { path: "../docs", description: "Use for product documentation", hidden: true },
                },
                attachment: { image: { auto_resize: false, max_width: 1200 } },
                provider: {
                  custom: {
                    options: { apiKey: "secret" },
                    models: {
                      model: {
                        options: { reasoningEffort: "high" },
                        variants: { fast: { temperature: 0.2 } },
                      },
                    },
                  },
                  openai: {
                    npm: "@ai-sdk/openai",
                    options: { apiKey: "secret", organization: "org" },
                    models: {
                      model: {
                        options: { temperature: 0.3, reasoningEffort: "high", serviceTier: "priority" },
                        variants: { high: { reasoningEffort: "high", reasoningSummary: "auto" } },
                      },
                    },
                  },
                  anthropic: {
                    npm: "@ai-sdk/anthropic",
                    models: {
                      model: {
                        options: {
                          effort: "high",
                          taskBudget: 4096,
                          metadata: { userId: "user-1" },
                        },
                      },
                    },
                  },
                },
                compaction: { auto: true, tail_turns: 3, preserve_recent_tokens: 2000, reserved: 10000 },
                experimental: { mcp_timeout: 5000 },
                mcp: {
                  local: { type: "local", command: ["node", "server.js"], enabled: false, timeout: 10000 },
                  remote: {
                    type: "remote",
                    url: "https://mcp.example.com",
                    oauth: { clientId: "client", callbackPort: 19876 },
                    timeout: 20000,
                  },
                },
              }),
            ),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            expect(documents[0]?.info).toBeInstanceOf(Config.Info)
            expect(documents[0]?.info.shell).toBe("/bin/zsh")
            expect(documents[0]?.info.default_agent).toBe("reviewer")
            expect(documents[0]?.info.snapshots).toBe(false)
            expect(documents[0]?.info.share).toBe("auto")
            expect(documents[0]?.info.permissions).toEqual([
              { action: "bash", resource: "*", effect: "ask" },
              { action: "edit", resource: "*.md", effect: "allow" },
              { action: "edit", resource: "*", effect: "deny" },
              { action: "question", resource: "*", effect: "deny" },
            ])
            expect(documents[0]?.info.agents?.reviewer).toMatchObject({
              system: "Review changes.",
              disabled: true,
              request: { body: { temperature: 0.2 } },
              permissions: [{ action: "read", resource: "*", effect: "allow" }],
            })
            expect(documents[0]?.info.plugins).toEqual([
              "opencode-helicone-session",
              { package: "@my-org/audit-plugin", options: { endpoint: "https://audit.example.com" } },
            ])
            expect(documents[0]?.info.skills).toEqual(["./skills", "https://example.com/.well-known/skills/"])
            expect(documents[0]?.info.references).toEqual({
              docs: { path: "../docs", description: "Use for product documentation", hidden: true },
            })
            expect(documents[0]?.info.attachments).toEqual({ image: { auto_resize: false, max_width: 1200 } })
            expect(documents[0]?.info.providers?.custom).toMatchObject({
              request: { body: { apiKey: "secret" } },
              models: {
                model: {
                  request: { body: { reasoningEffort: "high" } },
                  variants: [{ id: "fast", body: { temperature: 0.2 } }],
                },
              },
            })
            expect(documents[0]?.info.providers?.openai).toMatchObject({
              api: { settings: {} },
              request: { headers: { Authorization: "Bearer secret", "OpenAI-Organization": "org" } },
              models: {
                model: {
                  request: {
                    body: { temperature: 0.3, reasoning: { effort: "high" }, service_tier: "priority" },
                  },
                  variants: [{ id: "high", body: { reasoning: { effort: "high", summary: "auto" } } }],
                },
              },
            })
            expect(documents[0]?.info.providers?.anthropic).toMatchObject({
              models: {
                model: {
                  request: {
                    body: {
                      output_config: { effort: "high", task_budget: 4096 },
                      metadata: { user_id: "user-1" },
                    },
                  },
                },
              },
            })
            expect(documents[0]?.info.compaction).toEqual({
              auto: true,
              prune: undefined,
              keep: { tokens: 2000 },
              buffer: 10000,
            })
            expect(documents[0]?.info.mcp).toMatchObject({
              timeout: { request: 5000 },
              servers: {
                local: {
                  type: "local",
                  command: ["node", "server.js"],
                  disabled: true,
                  timeout: { request: 10000 },
                },
                remote: {
                  type: "remote",
                  url: "https://mcp.example.com",
                  oauth: { client_id: "client", callback_port: 19876 },
                  timeout: { request: 20000 },
                },
              },
            })
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  // kilocode_change start - the v1 CLI configuration service decodes documents with ConfigV1.Info directly
  it.effect("keeps a local MCP working directory on the v1 configuration schema", () =>
    Effect.sync(() => {
      const info = Schema.decodeUnknownSync(ConfigV1.Info, { onExcessProperty: "ignore" })({
        mcp: { probe: { type: "local", command: ["node", "server.js"], cwd: "./srv" } },
      })

      expect(info.mcp?.probe).toMatchObject({ type: "local", cwd: "./srv" })
    }),
  )

  it.live("carries a local MCP working directory and the provider selection out of a v1 document", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(tmp.path, "kilo.json"),
              JSON.stringify({
                enabled_providers: ["anthropic"],
                disabled_providers: ["google"],
                mcp: {
                  probe: {
                    type: "local",
                    command: ["node", "server.js"],
                    cwd: "./srv",
                    environment: { PROBE: "1" },
                  },
                },
              }),
            ),
          )

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const policy = yield* Policy.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            expect(documents[0]?.info.mcp?.servers?.probe).toMatchObject({
              type: "local",
              command: ["node", "server.js"],
              cwd: "./srv",
              environment: { PROBE: "1" },
            })
            expect(yield* policy.evaluate("provider.use", "anthropic", "allow")).toBe("allow")
            expect(yield* policy.evaluate("provider.use", "openai", "allow")).toBe("deny")
            expect(yield* policy.evaluate("provider.use", "google", "allow")).toBe("deny")
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("applies translated provider lists with document precedence, not key precedence", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const global = path.join(tmp.path, "global")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(global, { recursive: true })
            await fs.writeFile(
              path.join(global, "kilo.json"),
              JSON.stringify({ enabled_providers: ["anthropic", "openai"] }),
            )
            await fs.writeFile(path.join(tmp.path, "kilo.json"), JSON.stringify({ enabled_providers: ["anthropic"] }))
          })

          return yield* Effect.gen(function* () {
            const policy = yield* Policy.Service
            // Policies resolve per document, so the user-global allow for openai
            // decides the result even though the project list omits the provider.
            expect(yield* policy.evaluate("provider.use", "anthropic", "allow")).toBe("allow")
            expect(yield* policy.evaluate("provider.use", "openai", "allow")).toBe("allow")
            expect(yield* policy.evaluate("provider.use", "google", "allow")).toBe("deny")
          }).pipe(Effect.provide(testLayer(tmp.path, global)))
        })
      }),
    ),
  )
  // kilocode_change end

  it.live("ignores an invalid file while loading valid config values", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              fs.writeFile(path.join(tmp.path, "opencode.json"), JSON.stringify({ $schema: "base" })),
              fs.writeFile(path.join(tmp.path, "opencode.jsonc"), "{ invalid"),
            ]),
          )
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents.map((document) => document.info.$schema)).toEqual(["base"])
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  // kilocode_change start - each configuration document is decoded value by value
  const capture = (directory: string) => {
    const logs: unknown[] = []
    const layer = testLayer(directory).pipe(
      Layer.provide(
        Logger.layer([
          Logger.make<unknown, void>((options) => {
            logs.push(options.message)
          }),
        ]),
      ),
    )
    return { logs, layer }
  }
  const reported = (logs: unknown[], message: string) =>
    logs.filter((item): item is [string, Record<string, unknown>] => Array.isArray(item) && item[0] === message)

  const invalidFieldDocument = {
    share: "sometimes",
    autoupdate: "sure",
    model: "anthropic/claude",
    permissions: [{ action: "bash", resource: "git push*", effect: "deny" as const }],
    agents: {
      reviewer: {
        description: "reviews changes",
        steps: "twelve",
        permissions: [{ action: "edit", resource: "*", effect: "deny" as const }],
      },
    },
    experimental: {
      policies: [{ effect: "deny" as const, action: "provider.use" as const, resource: "openai" }],
    },
  }

  it.live("keeps valid rules and settings when an unrelated field is invalid", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(path.join(tmp.path, "kilo.json"), JSON.stringify(invalidFieldDocument)),
          )
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const policy = yield* Policy.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            const info = documents[0]?.info
            if (!info) throw new Error("expected the document to load")
            expect(info.share).toBeUndefined()
            expect(info.autoupdate).toBeUndefined()
            expect(info.model).toBe("anthropic/claude")
            expect(info.permissions).toEqual([{ action: "bash", resource: "git push*", effect: "deny" }])
            expect(info.agents?.reviewer?.description).toBe("reviews changes")
            expect(info.agents?.reviewer?.steps).toBeUndefined()
            expect(info.agents?.reviewer?.permissions).toEqual([{ action: "edit", resource: "*", effect: "deny" }])
            expect(info.experimental?.policies).toEqual([
              { effect: "deny", action: "provider.use", resource: "openai" },
            ])
            expect(yield* policy.evaluate("provider.use", "openai", "allow")).toBe("deny")
          }).pipe(Effect.provide(testLayer(tmp.path)))
        }),
      ),
    ),
  )

  it.live("reports the file and the field of every skipped value", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "kilo.json")
          yield* Effect.promise(() => fs.writeFile(file, JSON.stringify(invalidFieldDocument)))
          const { logs, layer } = capture(tmp.path)
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            yield* config.entries()
            const skipped = reported(logs, "skipping invalid configuration value")
            expect(
              skipped.map(([, context]) => context.path).toSorted((a, b) => String(a).localeCompare(String(b))),
            ).toEqual(["$.agents.reviewer.steps", "$.autoupdate", "$.share"])
            for (const [, context] of skipped) {
              expect(context.source).toBe(file)
              expect(typeof context.message).toBe("string")
            }
          }).pipe(Effect.provide(layer))
        }),
      ),
    ),
  )

  it.live("reports an unparsable file with its path and the syntax error", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "kilo.jsonc")
          yield* Effect.promise(() => fs.writeFile(file, '{\n  "share": "manual"\n  "model":\n}'))
          const { logs, layer } = capture(tmp.path)
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")
            expect(documents).toHaveLength(0)
            const syntax = reported(logs, "skipping unparsable configuration file")
            expect(syntax.length).toBeGreaterThan(0)
            const first = syntax[0]?.[1]
            expect(first?.source).toBe(file)
            expect(first?.path).toBe("$")
            expect(String(first?.message)).toContain("CommaExpected at line 3, column 3")
          }).pipe(Effect.provide(layer))
        }),
      ),
    ),
  )

  it.live("reports nothing for a valid configuration", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(tmp.path, "kilo.json"),
              JSON.stringify({ share: "manual", permissions: [{ action: "bash", resource: "*", effect: "ask" }] }),
            ),
          )
          const { logs, layer } = capture(tmp.path)
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")
            expect(documents).toHaveLength(1)
            expect(documents[0]?.info.permissions).toEqual([{ action: "bash", resource: "*", effect: "ask" }])
            expect(
              logs.filter((item) => Array.isArray(item) && item[0] === "skipping invalid configuration value"),
            ).toEqual([])
            expect(
              logs.filter((item) => Array.isArray(item) && item[0] === "skipping unparsable configuration file"),
            ).toEqual([])
          }).pipe(Effect.provide(layer))
        }),
      ),
    ),
  )
  // kilocode_change end

  // kilocode_change start - a legacy document is decoded value by value at both migration stages
  it.live("keeps the valid settings of a legacy document when one value is invalid", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const file = path.join(tmp.path, "opencode.json")
          yield* Effect.promise(() =>
            fs.writeFile(
              file,
              JSON.stringify({
                model: "anthropic/claude",
                snapshot: "nope",
                permission: {
                  bash: { "git push*": "deny" },
                  edit: { "*": "nonsense" },
                },
              }),
            ),
          )
          const { logs, layer } = capture(tmp.path)
          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const documents = (yield* config.entries()).filter((entry) => entry.type === "document")

            expect(documents).toHaveLength(1)
            const info = documents[0]?.info
            if (!info) throw new Error("expected the legacy document to load")
            expect(info.model).toBe("anthropic/claude")
            expect(info.snapshots).toBeUndefined()
            expect(info.permissions).toEqual([{ action: "bash", resource: "git push*", effect: "deny" }])
            const skipped = reported(logs, "skipping invalid configuration value")
            expect(skipped.length).toBeGreaterThan(0)
            for (const [, context] of skipped) expect(context.source).toBe(file)
          }).pipe(Effect.provide(layer))
        }),
      ),
    ),
  )
  // kilocode_change end

  it.live("loads policy statements in reverse config order", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const global = path.join(tmp.path, "global")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(global, { recursive: true })
            await fs.writeFile(
              path.join(global, "opencode.json"),
              JSON.stringify({
                experimental: { policies: [{ effect: "deny", action: "provider.use", resource: "openai" }] },
              }),
            )
            await fs.writeFile(
              path.join(tmp.path, "opencode.json"),
              JSON.stringify({
                experimental: { policies: [{ effect: "allow", action: "provider.use", resource: "openai" }] },
              }),
            )
          })

          return yield* Effect.gen(function* () {
            const policy = yield* Policy.Service

            expect(yield* policy.evaluate("provider.use", "openai", "allow")).toBe("deny")
          }).pipe(Effect.provide(testLayer(tmp.path, global)))
        })
      }),
    ),
  )

  // kilocode_change start - V2 config discovery follows Kilo roots and precedence
  it.live("loads Kilo configuration roots up to the project boundary", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const global = path.join(tmp.path, "global")
        const root = path.join(tmp.path, "repo")
        const parent = path.join(root, "packages")
        const directory = path.join(parent, "app")
        return Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await fs.mkdir(global, { recursive: true })
            await fs.mkdir(directory, { recursive: true })
            await Promise.all(
              [root, directory].flatMap((dir) =>
                [".kilocode", ".kilo", ".opencode"].map((name) => fs.mkdir(path.join(dir, name), { recursive: true })),
              ),
            )
            await Promise.all([
              fs.writeFile(path.join(tmp.path, "opencode.json"), JSON.stringify({ $schema: "outside" })),
              fs.writeFile(path.join(global, "kilo.json"), JSON.stringify({ $schema: "global" })),
              fs.writeFile(path.join(root, "kilo.json"), JSON.stringify({ $schema: "root" })),
              fs.writeFile(path.join(parent, "opencode.jsonc"), JSON.stringify({ $schema: "parent" })),
              fs.writeFile(path.join(directory, "opencode.json"), JSON.stringify({ $schema: "directory" })),
              fs.writeFile(path.join(root, ".kilocode", "opencode.json"), JSON.stringify({ $schema: "root-kilocode" })),
              fs.writeFile(path.join(root, ".kilo", "kilo.json"), JSON.stringify({ $schema: "root-kilo" })),
              fs.writeFile(
                path.join(directory, ".kilocode", "opencode.jsonc"),
                JSON.stringify({ $schema: "directory-kilocode" }),
              ),
              fs.writeFile(path.join(directory, ".kilo", "kilo.jsonc"), JSON.stringify({ $schema: "directory-kilo" })),
              fs.writeFile(path.join(root, ".opencode", "opencode.json"), JSON.stringify({ $schema: "ignored" })),
            ])
          })

          return yield* Effect.gen(function* () {
            const config = yield* Config.Service
            const entries = yield* config.entries()
            const documents = entries.filter((entry) => entry.type === "document")

            expect(entries.filter((entry) => entry.type === "directory").map((entry) => entry.path)).toEqual([
              AbsolutePath.make(global),
              AbsolutePath.make(path.join(root, ".kilocode")),
              AbsolutePath.make(path.join(root, ".kilo")),
              AbsolutePath.make(path.join(directory, ".kilocode")),
              AbsolutePath.make(path.join(directory, ".kilo")),
            ])
            expect(documents.map((document) => document.info.$schema)).toEqual([
              "global",
              "root",
              "parent",
              "directory",
              "root-kilocode",
              "root-kilo",
              "directory-kilocode",
              "directory-kilo",
            ])
            expect(Config.latest(entries, "$schema")).toBe("directory-kilo")
            expect(entries.map((entry) => (entry.type === "document" ? entry.info.$schema : entry.path))).toEqual([
              "global",
              AbsolutePath.make(global),
              "root",
              "parent",
              "directory",
              "root-kilocode",
              AbsolutePath.make(path.join(root, ".kilocode")),
              "root-kilo",
              AbsolutePath.make(path.join(root, ".kilo")),
              "directory-kilocode",
              AbsolutePath.make(path.join(directory, ".kilocode")),
              "directory-kilo",
              AbsolutePath.make(path.join(directory, ".kilo")),
            ])
          }).pipe(
            Effect.provide(
              testLayer(directory, global, root, {
                type: "git",
                store: AbsolutePath.make(path.join(root, ".git")),
              }),
            ),
          )
        })
      }),
    ),
  )
  // kilocode_change end
})

import path from "path"
import fs from "fs/promises"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Logger } from "effect"
import { Config } from "@opencode/core/config"
import { ConfigDiscovery } from "@opencode/core/config/discovery"
import { Bus } from "@opencode/core/bus"
import { Credential } from "@opencode/core/credential"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { KiloConfigDiscovery } from "@opencode/core/kilocode/config/discovery"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { projectDefaults } from "@opencode/core/kilocode/config/project-defaults"
import { Location } from "@opencode/core/location"
import { ManagedPolicy } from "@opencode/core/managed-policy"
import { AbsolutePath } from "@opencode/core/schema"
import { WellKnown } from "@opencode/core/wellknown"
import { Global } from "@opencode/util/global"
import { FSUtil } from "@opencode/util/fs-util"
import { AppProcess } from "@opencode/util/process"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { ChildProcess } from "effect/process"
import { emptyCredentialNode, emptyWellknownNode } from "../../fixture/config-nodes"
import { location } from "../../fixture/location"
import { withEnv } from "../../fixture/env"
import { tmpdirScoped } from "../../fixture/tmpdir"
import { it } from "../../lib/effect"

// The Config graph with the replacement the Kilo host passes to every server (KiloHost.overrides). Without it,
// Config keeps the upstream names, which the upstream tests in test/config cover.
function configLayer(input: {
  directory: string
  global: string
  project?: string
  canonical?: string
  git?: boolean
  options?: Config.Options
  overrides?: LayerNode.Replacements
}) {
  const project = AbsolutePath.make(input.project ?? input.directory)
  const vcs = input.git ? { type: "git" as const, store: AbsolutePath.make(path.join(project, ".git")) } : undefined
  const located = location({ directory: AbsolutePath.make(input.directory) }, { projectDirectory: project, vcs })
  const built = AppNodeBuilder.build(LayerNode.group([Config.node, Bus.node]), [
    Config.node.replace(Config.configured({ system: false, ...input.options })),
    ConfigDiscovery.node.replace(Layer.succeed(ConfigDiscovery.LayoutService, KiloConfigDiscovery.layout)),
    Location.node.replace(
      Layer.succeed(
        Location.Service,
        Location.Service.of(
          input.canonical === undefined
            ? located
            : { ...located, project: { ...located.project, canonical: AbsolutePath.make(input.canonical) } },
        ),
      ),
    ),
    Global.node.replace(Global.layerWith({ config: input.global, home: path.join(input.global, "home") })),
    Credential.node.replace(emptyCredentialNode),
    WellKnown.node.replace(emptyWellknownNode),
    Watcher.node.replace(Watcher.testLayer),
    ...(input.overrides ?? []),
  ])
  // Merge the watcher layer by reference so Watcher.Test resolves to the instance the built graph uses.
  return Layer.mergeAll(built, Watcher.testLayer)
}

const write = (file: string, value: unknown) =>
  Effect.promise(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(value))
  })

const shells = Effect.gen(function* () {
  const config = yield* Config.Service
  return (yield* config.entries()).flatMap((entry) =>
    entry.type === "document" && entry.info.shell ? [entry.info.shell] : [],
  )
})

const directories = (root: string) =>
  Effect.gen(function* () {
    const config = yield* Config.Service
    return (yield* config.entries()).flatMap((entry) =>
      entry.type === "directory" && entry.path.startsWith(root) ? [path.relative(root, entry.path)] : [],
    )
  })

describe("Kilo config discovery", () => {
  it.live("loads repository MCP servers below native config only from eligible release directories", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const file = path.join(directory, ".kilo", "mcp.json")
      yield* write(file, {
        mcpServers: {
          local: { command: "fixture", args: ["--stdio"], env: { KEY: "value" }, disabled: true },
          remote: { type: "sse", url: "https://example.invalid", headers: { KEY: "{env:SECRET}" }, disabled: true },
          invalid: null,
        },
      })
      const native = {
        local: { type: "local" as const, command: ["canonical"], disabled: true, environment: { LOCAL_ONLY: "fixture" } },
      }
      yield* write(path.join(global, "kilo.json"), { mcp: { servers: native } })
      const layout = {
        ...KiloConfigDiscovery.layout,
        names: ["kilo.json"],
        directories: [".kilo"],
        directoryFiles: ["kilo.json"],
        projectDefaults,
      }
      const read = (project: boolean) =>
        Effect.gen(function* () {
          const config = yield* Config.Service
          return (yield* config.entries()).flatMap((entry) =>
            entry.type === "document" && entry.info.mcp ? [entry.info.mcp.servers] : [],
          )
        }).pipe(
          Effect.provide(
            configLayer({
              directory,
              global,
              git: true,
              options: { project },
              overrides: [ConfigDiscovery.node.replace(Layer.succeed(ConfigDiscovery.LayoutService, layout))],
            }),
          ),
        )
      expect(yield* read(true)).toEqual([
        {
          local: { type: "local", command: ["fixture", "--stdio"], environment: { KEY: "value" }, disabled: true },
          remote: { type: "remote", url: "https://example.invalid", headers: { KEY: "{env:SECRET}" }, disabled: true },
        },
        native,
      ])
      expect(yield* read(false)).toEqual([native])
      yield* write(path.join(directory, "kilo.json"), { mcp: { local: { enabled: false }, remote: { enabled: true } } })
      expect((yield* read(true)).at(-1)).toEqual({
        ...native,
        remote: { type: "remote", url: "https://example.invalid", headers: { KEY: "{env:SECRET}" }, disabled: false },
      })
      yield* write(path.join(directory, "kilo.json"), {
        mcp: {
          local: { type: "local", command: ["new-command"] },
          remote: { type: "remote", url: "https://other.invalid" },
        },
      })
      const merged = (yield* read(true)).at(-1)
      expect(merged?.local).toMatchObject({ command: ["new-command"], disabled: true })
      expect(merged?.local).not.toHaveProperty("environment")
      expect(merged?.remote).toMatchObject({ url: "https://other.invalid", disabled: true })
      expect(merged?.remote).not.toHaveProperty("headers")
      yield* Effect.promise(() => fs.unlink(path.join(directory, "kilo.json")))
      const outside = path.join(tmp.path, "outside.json")
      yield* Effect.promise(() => fs.rename(file, outside))
      yield* Effect.promise(() => fs.symlink(outside, file))
      expect(yield* read(true)).toEqual([native])
    }),
  )

  test("uses Kilo's managed directory on each platform", () => {
    const system = KiloConfigDiscovery.layout.systemDirectory!
    expect(system("darwin", {})).toBe(AbsolutePath.make("/Library/Application Support/kilo"))
    expect(system("linux", {})).toBe(AbsolutePath.make("/etc/kilo"))
    expect(system("win32", { ProgramData: "D:\\ProgramData" })).toBe(AbsolutePath.make("D:\\ProgramData\\kilo"))
    expect(system("win32", { ProgramData: "D:/ProgramData/" })).toBe(AbsolutePath.make("D:\\ProgramData\\kilo"))
    expect(system("win32", {})).toBe(AbsolutePath.make("C:\\ProgramData\\kilo"))
    // The managed directory keeps the stable product names, not the internal `kilo2.*` names.
    expect(KiloConfigDiscovery.layout.systemFiles).toEqual(["kilo.jsonc", "kilo.json"])
    expect(ConfigDiscovery.systemDirectory("darwin", {})).toBe(
      AbsolutePath.make("/Library/Application Support/opencode"),
    )
    expect(ConfigDiscovery.systemDirectory("linux", { KILO_TEST_MANAGED_CONFIG_DIR: "/managed-test" })).toBe(
      AbsolutePath.make("/etc/opencode"),
    )
  })

  it.effect("the production layout ignores an ambient KILO_TEST_MANAGED_CONFIG_DIR", () =>
    withEnv({ KILO_TEST_MANAGED_CONFIG_DIR: "/managed-test", ProgramData: "D:\\ProgramData" }, () =>
      Effect.sync(() => {
        const system = KiloConfigDiscovery.layout.systemDirectory!
        expect(system("darwin", process.env)).toBe(AbsolutePath.make("/Library/Application Support/kilo"))
        expect(system("linux", process.env)).toBe(AbsolutePath.make("/etc/kilo"))
        expect(system("win32", process.env)).toBe(AbsolutePath.make("D:\\ProgramData\\kilo"))
      }),
    ),
  )

  it.live("managed files override user, explicit, project and runtime settings and retain Kilo policy fields", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const managed = path.join(tmp.path, "managed")
      const explicit = path.join(tmp.path, "explicit.json")
      yield* write(path.join(global, "kilo.jsonc"), { hide_prompt_training_models: false, shell: "user" })
      yield* write(explicit, { hide_prompt_training_models: false, shell: "explicit" })
      yield* write(path.join(project, ".kilo", "kilo.json"), { hide_prompt_training_models: false, shell: "project" })
      yield* write(path.join(managed, "kilo.jsonc"), { hide_prompt_training_models: false, shell: "managed-jsonc" })
      yield* write(path.join(managed, "kilo.json"), {
        hide_prompt_training_models: true,
        shell: "managed-json",
        policies: [{ effect: "deny", action: "tool.use", resource: "shell:*" }],
      })
      // The managed directory keeps the stable product names, so an internal or OpenCode-named file is ignored.
      yield* write(path.join(managed, "kilo2.json"), { hide_prompt_training_models: false, shell: "internal-kilo2" })
      yield* write(path.join(managed, "opencode.json"), { hide_prompt_training_models: false, shell: "opencode" })

      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        expect(yield* shells).toEqual(["user", "explicit", "project", "runtime", "managed-jsonc", "managed-json"])
        expect(yield* KiloConfigPolicy.get(config)).toEqual({ hide_prompt_training_models: true })
        const entries = yield* config.entries()
        expect(entries.some((entry) => entry.type === "document" && entry.info.policies?.length)).toBe(true)
        const watcher = yield* Watcher.Test
        expect(yield* watcher.subscriptions()).toContainEqual(
          expect.objectContaining({ type: "directory", path: managed }),
        )
      }).pipe(
        Effect.provide(
          configLayer({
            directory: project,
            global,
            git: true,
            options: {
              system: managed,
              file: explicit,
              content: JSON.stringify({ hide_prompt_training_models: false, shell: "runtime" }),
            },
          }),
        ),
      )
      // Disabling managed discovery must leave the user/project policy effective.
      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        expect(yield* KiloConfigPolicy.get(config)).toEqual({ hide_prompt_training_models: false })
      }).pipe(Effect.provide(configLayer({ directory: project, global, git: true })))
    }),
  )

  it.live("a project or global layer cannot override a managed policy or a managed setting", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const managed = path.join(tmp.path, "managed")
      // The managed deny for `shell:*` outranks the nearest project allow for the same resource.
      yield* write(path.join(global, "kilo.json"), {
        shell: "user",
        policies: [{ effect: "allow", action: "tool.use", resource: "shell:*" }],
      })
      yield* write(path.join(project, "kilo.json"), {
        shell: "project",
        policies: [{ effect: "allow", action: "tool.use", resource: "shell:*" }],
      })
      yield* write(path.join(managed, "kilo.json"), {
        shell: "managed",
        policies: [{ effect: "deny", action: "tool.use", resource: "shell:*" }],
      })

      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const entries = yield* config.entries()
        const statements = ManagedPolicy.statements(entries)
        expect(ManagedPolicy.decision(statements, "tool.use", "shell:rm -rf")).toBe("deny")
        expect(Config.latest(entries, "shell")).toBe("managed")
      }).pipe(Effect.provide(configLayer({ directory: project, global, git: true, options: { system: managed } })))
    }),
  )

  it.live("warns about an unknown global key without rejecting the document or promoting legacy notes", () => {
    const warnings: unknown[] = []
    const logger = Logger.map(Logger.formatStructured, (entry) => {
      if (entry.level !== "WARN" || !Array.isArray(entry.message)) return
      if (entry.message[0] === "configuration normalization diagnostic") warnings.push(entry.message[1])
    })
    return Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const global = path.join(tmp.path, "global")
      const file = path.join(global, "kilo.json")
      yield* write(file, { shel: "zsh", shell: "sh", layout: "legacy" })

      expect(yield* shells.pipe(Effect.provide(configLayer({ directory: tmp.path, global })))).toEqual(["sh"])
      expect(warnings).toEqual([
        { source: file, path: "$.shel", kind: "unsupported", action: 'ignored unrecognized key "shel"' },
      ])
    }).pipe(Effect.provide(Logger.layer([logger])))
  })

  it.live(
    "warns about a malformed managed privacy flag without dropping permission policies or logging its value",
    () => {
      const messages: unknown[] = []
      const logger = Logger.map(Logger.formatStructured, (entry) => messages.push(entry.message))
      return Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const project = path.join(tmp.path, "repo")
        const global = path.join(tmp.path, "global")
        const managed = path.join(tmp.path, "managed")
        const file = path.join(managed, "kilo.json")
        yield* write(path.join(project, "kilo.json"), { hide_prompt_training_models: false })
        yield* write(file, {
          hide_prompt_training_models: "sensitive-invalid-value",
          policies: [{ effect: "deny", action: "tool.use", resource: "shell:*" }],
        })
        yield* Effect.gen(function* () {
          const config = yield* Config.Service
          const entries = yield* config.entries()
          expect(
            entries.flatMap((entry) =>
              entry.type === "document" && entry.path === file ? (entry.info.policies ?? []) : [],
            ),
          ).toEqual([{ effect: "deny", action: "tool.use", resource: "shell:*" }])
          expect(yield* KiloConfigPolicy.get(config)).toEqual({ hide_prompt_training_models: false })
        }).pipe(Effect.provide(configLayer({ directory: project, global, options: { system: managed } })))
        expect(messages).toContainEqual([
          "configuration normalization diagnostic",
          expect.objectContaining({
            source: file,
            path: "$.hide_prompt_training_models",
            kind: "invalid",
            action: expect.stringContaining("expected a boolean"),
          }),
        ])
        expect(JSON.stringify(messages)).not.toContain("sensitive-invalid-value")
      }).pipe(Effect.provide(Logger.layer([logger])))
    },
  )

  it.live("privacy_mode in the global or the project kilo.json turns privacy mode on, and an invalid value is logged", () => {
    const messages: unknown[] = []
    const logger = Logger.map(Logger.formatStructured, (entry) => messages.push(entry.message))
    return Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const read = Effect.gen(function* () {
        const config = yield* Config.Service
        return KiloConfigPolicy.privacyMode(yield* config.entries())
      }).pipe(Effect.provide(configLayer({ directory: project, global })))

      yield* write(path.join(global, "kilo.json"), { privacy_mode: true })
      yield* write(path.join(project, "kilo.json"), { privacy_mode: false })
      expect(yield* read).toBe(true)

      yield* write(path.join(global, "kilo.json"), {})
      yield* write(path.join(project, "kilo.json"), { privacy_mode: true })
      expect(yield* read).toBe(true)

      yield* write(path.join(project, "kilo.json"), {})
      expect(yield* read).toBe(false)

      const file = path.join(project, "kilo.json")
      yield* write(file, { privacy_mode: "yes", shell: "project" })
      expect(yield* read).toBe(false)
      expect(messages).toContainEqual([
        "configuration normalization diagnostic",
        expect.objectContaining({
          source: file,
          path: "$.privacy_mode",
          kind: "invalid",
          action: expect.stringContaining("expected a boolean"),
        }),
      ])
    }).pipe(Effect.provide(Logger.layer([logger])))
  })

  const mac = process.platform === "darwin" ? it.live : it.live.skip
  mac("MDM preferences stay above the managed directory with an injected discovery layout", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const managed = path.join(tmp.path, "managed")
      const plist = path.join(tmp.path, "managed.plist")
      yield* write(path.join(project, "kilo.json"), { hide_prompt_training_models: false })
      yield* write(path.join(managed, "kilo.json"), { hide_prompt_training_models: false, shell: "managed" })
      yield* Effect.promise(() =>
        fs.writeFile(
          plist,
          `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>hide_prompt_training_models</key><true/><key>shell</key><string>MDM</string>
<key>PayloadIdentifier</key><string>ai.opencode.managed</string></dict></plist>`,
        ),
      )
      const preferences = path.join("/Library/Managed Preferences", "ai.opencode.managed.plist")
      const files = FSUtil.node.mapLayer((layer) =>
        Layer.effect(
          FSUtil.Service,
          Effect.map(FSUtil.Service, (fs) => ({
            ...fs,
            isFile: (file: string) =>
              file.startsWith("/Library/Managed Preferences/") ? Effect.succeed(file === preferences) : fs.isFile(file),
          })),
        ).pipe(Layer.provide(layer)),
      )
      const processes = AppProcess.node.mapLayer((layer) =>
        Layer.effect(
          AppProcess.Service,
          Effect.map(AppProcess.Service, (process) => ({
            ...process,
            run: (command: ChildProcess.Command, options?: AppProcess.RunOptions) => {
              expect(command._tag).toBe("StandardCommand")
              if (command._tag !== "StandardCommand") return Effect.die("unexpected process")
              expect(command.command).toBe("plutil")
              expect(command.args).toEqual(["-convert", "json", "-o", "-", preferences])
              return process.run(ChildProcess.make("plutil", ["-convert", "json", "-o", "-", plist]), options)
            },
          })),
        ).pipe(Layer.provide(layer)),
      )
      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        expect(yield* KiloConfigPolicy.get(config)).toEqual({ hide_prompt_training_models: true })
        expect(yield* shells).toEqual(["managed", "MDM"])
      }).pipe(
        Effect.provide(
          configLayer({
            directory: project,
            global,
            git: true,
            options: { system: true },
            overrides: [
              ConfigDiscovery.node.replace(
                Layer.succeed(ConfigDiscovery.LayoutService, {
                  ...KiloConfigDiscovery.layout,
                  systemDirectory: () => AbsolutePath.make(managed),
                }),
              ),
              FSUtil.node.replace(files),
              AppProcess.node.replace(processes),
            ],
          }),
        ),
      )
    }),
  )

  it.live("reads kilo.json and kilo.jsonc at each level, farthest first and .jsonc after .json", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const nested = path.join(project, "app")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(project, "kilo.jsonc"), { shell: "root-jsonc" })
      yield* write(path.join(nested, "kilo.jsonc"), { shell: "nested-jsonc" })
      yield* write(path.join(nested, "kilo.json"), { shell: "nested-json" })

      expect(
        yield* shells.pipe(Effect.provide(configLayer({ directory: nested, project, global, git: true }))),
      ).toEqual(["root-jsonc", "nested-json", "nested-jsonc"])
    }),
  )

  it.live("ignores kilo2, kilocode and OpenCode config next to the kilo files", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(project, "kilo.json"), { shell: "kilo" })
      yield* write(path.join(project, "kilo2.json"), { shell: "kilo2-json" })
      yield* write(path.join(project, "kilo2.jsonc"), { shell: "kilo2-jsonc" })
      yield* write(path.join(project, ".kilo2", "kilo2.json"), { shell: "kilo2-dir" })
      yield* write(path.join(project, ".kilo2", "kilo.json"), { shell: "kilo2-dir-kilo-file" })
      yield* write(path.join(project, "opencode.json"), { shell: "opencode-json" })
      yield* write(path.join(project, "opencode.jsonc"), { shell: "opencode-jsonc" })
      yield* write(path.join(project, ".opencode", "opencode.json"), { shell: "dot-opencode" })
      yield* write(path.join(project, ".kilocode", "kilo.json"), { shell: "dot-kilocode" })
      yield* write(path.join(global, "opencode.jsonc"), { shell: "global-opencode" })
      yield* write(path.join(global, "kilo2.json"), { shell: "global-kilo2-json" })
      yield* write(path.join(global, "kilo2.jsonc"), { shell: "global-kilo2-jsonc" })

      const layer = configLayer({ directory: project, global, git: true })
      expect(yield* shells.pipe(Effect.provide(layer))).toEqual(["kilo"])
      expect(yield* directories(tmp.path).pipe(Effect.provide(layer))).toEqual(["global"])
    }),
  )

  it.live("reads the global directory and .kilo in their Kilo v1 file orders", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      for (const name of ["kilo.jsonc", "kilo.json"]) {
        yield* write(path.join(global, name), { shell: `global-${name}` })
        yield* write(path.join(project, ".kilo", name), { shell: `dir-${name}` })
      }

      const layer = configLayer({ directory: project, global, git: true })
      // The global directory and project roots let .jsonc win; .kilo lets .json win (v1 file order).
      expect(yield* shells.pipe(Effect.provide(layer))).toEqual([
        "global-kilo.json",
        "global-kilo.jsonc",
        "dir-kilo.jsonc",
        "dir-kilo.json",
      ])
      // Commands, agents, modes, skills and plugins load from every directory entry.
      expect(yield* directories(tmp.path).pipe(Effect.provide(layer))).toEqual(["global", path.join("repo", ".kilo")])
    }),
  )

  it.live("KILO_CONFIG_DIR adds a config directory after the project and keeps the global one", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      const extra = path.join(tmp.path, "desktop")
      yield* write(path.join(global, "kilo.jsonc"), { shell: "global" })
      yield* write(path.join(project, "kilo.json"), { shell: "project" })
      yield* write(path.join(extra, "kilo.jsonc"), { shell: "extra-jsonc" })
      yield* write(path.join(extra, "kilo.json"), { shell: "extra-json" })
      yield* write(path.join(extra, ".kilo", "kilo.json"), { shell: "extra-dot-kilo" })

      // The directory reads like a project `.kilo` directory, so `.json` wins and a nested `.kilo` is not read.
      const read = (options?: Config.Options) =>
        withEnv({ KILO_CONFIG_DIR: extra }, () =>
          Effect.all([shells, directories(tmp.path)]).pipe(
            Effect.provide(configLayer({ directory: project, global, git: true, options })),
          ),
        )
      expect(yield* read()).toEqual([
        ["global", "project", "extra-jsonc", "extra-json"],
        ["global", "desktop"],
      ])
      expect(yield* read({ project: false })).toEqual([
        ["global", "extra-jsonc", "extra-json"],
        ["global", "desktop"],
      ])
      expect(yield* read({ global: false })).toEqual([["project"], []])
      expect(yield* read({ global: false, project: false })).toEqual([[], []])
      // An unset variable or a directory that does not exist adds nothing.
      expect(
        yield* withEnv({ KILO_CONFIG_DIR: path.join(tmp.path, "missing") }, () =>
          shells.pipe(Effect.provide(configLayer({ directory: project, global, git: true }))),
        ),
      ).toEqual(["global", "project"])
    }),
  )

  it.live("reads only the root files of the global directory, not .kilo inside it", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(global, "kilo.json"), { shell: "global-root" })
      yield* write(path.join(global, ".kilo", "kilo.json"), { shell: "global-dot-kilo" })
      yield* Effect.promise(() => fs.mkdir(project, { recursive: true }))

      const layer = configLayer({ directory: project, global, git: true })
      expect(yield* shells.pipe(Effect.provide(layer))).toEqual(["global-root"])
      expect(yield* directories(tmp.path).pipe(Effect.provide(layer))).toEqual(["global"])
    }),
  )

  it.live("the config watch skips the Agent Manager worktrees inside .kilo", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(project, ".kilo", "kilo.json"), { shell: "project" })
      yield* write(path.join(project, ".kilo", "worktrees", "feature", "kilo.json"), { shell: "worktree" })

      const subscriptions = yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const watcher = yield* Watcher.Test
        yield* config.entries()
        return yield* watcher.subscriptions()
      }).pipe(Effect.provide(configLayer({ directory: project, global, git: true })))

      const target = subscriptions.find((item) => item.path === path.join(project, ".kilo"))
      expect(target?.type === "directory" ? target.ignore : undefined).toContain("worktrees")
    }),
  )

  it.live("watches the Kilo names and .kilo in each project directory", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const global = path.join(tmp.path, "global")
      yield* Effect.promise(() => fs.mkdir(project, { recursive: true }))

      const subscriptions = yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const watcher = yield* Watcher.Test
        yield* config.entries()
        return yield* watcher.subscriptions()
      }).pipe(Effect.provide(configLayer({ directory: project, global, git: true })))

      expect(subscriptions).toContainEqual({
        type: "entries",
        path: AbsolutePath.make(project),
        names: [".agents", ".claude", ".kilo", "kilo.json", "kilo.jsonc"],
      })
    }),
  )

  it.live("stops at the worktree root, also when the location is a symlinked spelling", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const link = path.join(tmp.path, "link")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(tmp.path, "kilo.json"), { shell: "outside" })
      yield* write(path.join(tmp.path, ".kilo", "kilo.json"), { shell: "outside-dot" })
      yield* write(path.join(project, "kilo.json"), { shell: "root" })
      yield* Effect.promise(() => fs.mkdir(path.join(project, "app"), { recursive: true }))
      yield* Effect.promise(() => fs.symlink(project, link, process.platform === "win32" ? "junction" : undefined))

      expect(
        yield* shells.pipe(
          Effect.provide(configLayer({ directory: path.join(project, "app"), project, global, git: true })),
        ),
      ).toEqual(["root"])
      expect(
        yield* shells.pipe(
          Effect.provide(configLayer({ directory: path.join(link, "app"), project, global, git: true })),
        ),
      ).toEqual(["root"])
      // Outside version control the walk still reaches the filesystem root, like Kilo v1.
      expect(yield* shells.pipe(Effect.provide(configLayer({ directory: path.join(project, "app"), global })))).toEqual(
        ["outside", "root", "outside-dot"],
      )
    }),
  )

  it.live("reads a linked worktree's config first and falls back to the primary checkout", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const primary = path.join(tmp.path, "repo")
      const worktree = path.join(primary, ".kilo", "worktrees", "feature")
      const directory = path.join(worktree, "packages", "app")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(primary, "kilo.json"), { model: "kilo/primary" })
      yield* write(path.join(primary, ".kilo", "kilo.json"), { shell: "primary-dir", username: "primary-user" })
      yield* write(path.join(primary, "packages", "app", ".kilo", "kilo.json"), { timezone: "Europe/Berlin" })
      yield* write(path.join(worktree, ".kilo", "kilo.json"), { shell: "worktree-dir" })

      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        const entries = yield* config.entries()
        expect(yield* shells).toEqual(["primary-dir", "worktree-dir"])
        expect(Config.latest(entries, "shell")).toBe("worktree-dir")
        expect(Config.latest(entries, "username")).toBe("primary-user")
        expect(Config.latest(entries, "timezone")).toBe("Europe/Berlin")
        expect(String(Config.latest(entries, "model")?.providerID)).toBe("kilo")
        expect(String(Config.latest(entries, "model")?.model)).toBe("primary")
      }).pipe(Effect.provide(configLayer({ directory, project: worktree, canonical: primary, global, git: true })))
    }),
  )

  it.live("a normal checkout reads no primary fallback", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = path.join(tmp.path, "repo")
      const other = path.join(tmp.path, "other")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(project, ".kilo", "kilo.json"), { shell: "project" })
      yield* write(path.join(other, ".kilo", "kilo.json"), { shell: "other", username: "other-user" })

      yield* Effect.gen(function* () {
        const config = yield* Config.Service
        expect(yield* shells).toEqual(["project"])
        expect(Config.latest(yield* config.entries(), "username")).toBeUndefined()
      }).pipe(Effect.provide(configLayer({ directory: project, global, git: true })))
    }),
  )

  it.live("a linked worktree falls back only to the primary checkout's kilo config", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const primary = path.join(tmp.path, "repo")
      const worktree = path.join(primary, ".kilo", "worktrees", "feature")
      const global = path.join(tmp.path, "global")
      yield* write(path.join(primary, ".kilo", "kilo.json"), { shell: "primary-kilo" })
      yield* write(path.join(primary, ".kilo2", "kilo.json"), { shell: "primary-kilo2-dir" })
      yield* write(path.join(primary, ".kilo2", "kilo2.json"), { shell: "primary-kilo2-dir-json" })
      yield* write(path.join(primary, ".kilocode", "kilo.json"), { shell: "primary-kilocode" })
      yield* write(path.join(primary, "kilo2.json"), { shell: "primary-kilo2-root" })
      yield* write(path.join(primary, "kilo2.jsonc"), { shell: "primary-kilo2-root-jsonc" })
      yield* write(path.join(primary, "opencode.json"), { shell: "primary-opencode" })
      yield* write(path.join(worktree, ".kilo", "kilo.json"), { shell: "worktree-kilo" })

      expect(
        yield* shells.pipe(
          Effect.provide(configLayer({ directory: worktree, project: worktree, canonical: primary, global, git: true })),
        ),
      ).toEqual(["primary-kilo", "worktree-kilo"])
    }),
  )

  it.live("writes global config to kilo.jsonc, else an existing kilo.json, and never to kilo2 or opencode files", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const global = path.join(tmp.path, "global")
      const repo = path.join(tmp.path, "repo")
      yield* Effect.promise(() => fs.mkdir(repo, { recursive: true }))
      const update = Effect.gen(function* () {
        const config = yield* Config.Service
        yield* config.update!({ shell: "/bin/zsh" })
      }).pipe(Effect.provide(configLayer({ directory: repo, global })))
      const read = (name: string) => Effect.promise(() => Bun.file(path.join(global, name)).json())

      yield* write(path.join(global, "opencode.jsonc"), {})
      yield* write(path.join(global, "kilo2.json"), {})
      yield* update
      expect(yield* read("kilo.jsonc")).toEqual({ shell: "/bin/zsh" })
      expect(yield* read("opencode.jsonc")).toEqual({})
      expect(yield* read("kilo2.json")).toEqual({})

      yield* Effect.promise(() => fs.rm(path.join(global, "kilo.jsonc")))
      yield* write(path.join(global, "kilo.json"), {})
      yield* update
      expect(yield* read("kilo.json")).toEqual({ shell: "/bin/zsh" })
      expect((yield* Effect.promise(() => fs.readdir(global))).toSorted()).toEqual([
        "kilo.json",
        "kilo2.json",
        "opencode.jsonc",
      ])

      // With both files, .jsonc wins, like Kilo v1.
      yield* write(path.join(global, "kilo.jsonc"), {})
      yield* write(path.join(global, "kilo.json"), {})
      yield* update
      expect(yield* read("kilo.jsonc")).toEqual({ shell: "/bin/zsh" })
      expect(yield* read("kilo.json")).toEqual({})
    }),
  )
})

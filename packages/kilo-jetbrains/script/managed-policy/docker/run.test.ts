import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DockerCommandResult, DockerRuntime } from "../../../../kilo-e2e/src/docker"
import { ZSH_SCENARIO_SELECTORS } from "../../../../kilo-e2e/src/managed-policy/scenarios"
import {
  containerArgs,
  containerCommand,
  containerEnv,
  errorCode,
  execute,
  listScenarios,
  parseArgs,
  resolveConfig,
  resolvePluginZip,
  runMounts,
  UsageError,
  wrapperSelectors,
} from "./run"
import { parseVncPort, VNC_CONTAINER_PORT, vncBindHost, vncHostPort, vncUrl } from "./vnc"

const COMMIT = "a".repeat(40)

function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => null,
    (err: unknown) => err,
  )
}

function tempRoot() {
  return mkdtempSync(join(tmpdir(), "kilo-lab-run-"))
}

function distributionZip(root: string, name = "kilo.jetbrains-7.2.1-rc.24.zip") {
  const dir = join(root, "packages/kilo-jetbrains/build/distributions")
  mkdirSync(dir, { recursive: true })
  const zip = join(dir, name)
  writeFileSync(zip, "zip")
  return zip
}

function fakeRuntime(input: {
  exec?: (args: string[]) => DockerCommandResult | undefined
  spawn?: (args: string[]) => number
  calls?: string[][]
}): DockerRuntime {
  const calls = input.calls ?? []
  return {
    async exec(args) {
      calls.push(["exec", ...args])
      return input.exec?.(args) ?? { code: 0, stdout: "", stderr: "" }
    },
    spawn(args) {
      calls.push(["spawn", ...args])
      return { exited: Promise.resolve(input.spawn?.(args) ?? 0), kill() {} }
    },
    signals: { on() {}, off() {} },
  }
}

describe("JetBrains Docker lab wrapper argument parsing", () => {
  test("defaults to matrix with root e2e options and selectors", () => {
    const options = parseArgs([
      "--accept-consent",
      "--vnc-port",
      "6081",
      "--no-build",
      "--artifacts",
      "out",
      "--platform",
      "linux/amd64",
      "--",
      "BIN-01-neutral",
    ])
    expect(options).toMatchObject({
      command: "matrix",
      acceptConsent: true,
      vncPort: "6081",
      noBuild: true,
      artifacts: "out",
      platform: "linux/amd64",
      selectors: ["BIN-01-neutral"],
    })
    expect(parseArgs(["CFG", "--list"]).selectors).toEqual(["CFG"])
    expect(parseArgs(["--list", "CFG"]).list).toBe(true)
    expect(parseArgs(["install", "--kilo-zip=dist/kilo.zip"]).kiloZip).toBe("dist/kilo.zip")
    expect(parseArgs(["matrix", "--zsh"]).zsh).toBe(true)
  })

  test("preserves existing commands and flags", () => {
    expect(parseArgs(["install", "--kilo-zip", "x.zip", "--core-archive", "core.tgz", "--no-build"])).toMatchObject({
      command: "install",
      kiloZip: "x.zip",
      coreArchive: "core.tgz",
      noBuild: true,
    })
    expect(parseArgs(["desktop", "--timeout", "10"])).toMatchObject({ command: "desktop", timeout: "10" })
    expect(parseArgs(["consent", "--auto", "--timeout", "5", "--license-file", "/tmp/lic"])).toMatchObject({
      command: "consent",
      auto: true,
      timeout: "5",
      licenseFile: "/tmp/lic",
    })
    expect(parseArgs(["matrix", "--zsh", "--accept-consent", "--", "SHELL"]).selectors).toEqual(["SHELL"])
    expect(parseArgs(["evidence"]).command).toBe("evidence")
    expect(parseArgs(["shell"]).command).toBe("shell")
    expect(parseArgs(["build"]).command).toBe("build")
    expect(parseArgs(["help"]).command).toBe("help")
    expect(parseArgs(["--help"]).command).toBe("help")
  })

  test("rejects invalid options, values, and command combinations", () => {
    expect(() => parseArgs(["--bogus"])).toThrow(UsageError)
    expect(() => parseArgs(["--vnc-port"])).toThrow("Missing value for --vnc-port")
    for (const port of ["0", "65536", "abc", "-1"]) {
      expect(() => parseArgs(["--vnc-port", port])).toThrow(`Invalid --vnc-port value: ${port}`)
    }
    expect(() => parseArgs(["--platform", "windows/amd64"])).toThrow("Unsupported --platform value")
    expect(() => parseArgs(["--timeout", "0"])).toThrow("Invalid --timeout value")
    expect(() => parseArgs(["install", "--accept-consent"])).toThrow("Unknown option --accept-consent for install")
    expect(() => parseArgs(["install", "CFG"])).toThrow("Unexpected install arguments: CFG")
    expect(() => parseArgs(["desktop", "--license-file", "x"])).toThrow("Unknown option --license-file for desktop")
    expect(() => parseArgs(["--auto"])).toThrow("Unknown option --auto for matrix")
  })

  test("lists and validates selectors against the shared 106-case catalog", () => {
    expect(listScenarios(parseArgs(["--list"]))).toHaveLength(106)
    expect(listScenarios(parseArgs(["--list", "BIN-01-neutral"]))).toEqual(["BIN-01-neutral"])
    expect(listScenarios(parseArgs(["--list", "CFG"]))).toHaveLength(18)
    expect(wrapperSelectors(parseArgs(["--zsh"]))).toEqual([...ZSH_SCENARIO_SELECTORS])
    expect(listScenarios(parseArgs(["--list", "--zsh"]))).toHaveLength(11)
    expect(() => listScenarios(parseArgs(["--list", "nope"]))).toThrow("Unknown scenario selector")
  })
})

describe("JetBrains Docker lab wrapper planning and ports", () => {
  test("resolves config defaults, env overrides, and relative paths", () => {
    const config = resolveConfig(parseArgs(["--vnc-port", "6090", "--artifacts", "out"]), {
      env: {
        KILO_LAB_IMAGE: "kilo-test:img",
        KILO_LAB_STATE_VOLUME: "kilo-test-state",
        KILO_LAB_VNC_FALLBACK_TIMEOUT: "12",
      },
      cwd: "/host/work",
      root: "/host/repo",
      arch: "arm64",
      commit: COMMIT,
      tty: false,
    })
    expect(config).toMatchObject({
      image: "kilo-test:img",
      volume: "kilo-test-state",
      artifacts: "/host/work/out",
      platform: "linux/arm64",
      vncPort: 6090,
      commit: COMMIT,
      uid: 1000,
      gid: 1000,
      tty: false,
    })
    const fromEnv = resolveConfig(parseArgs([]), {
      env: { KILO_LAB_ARTIFACTS_DIR: "artifacts", KILO_LAB_PLATFORM: "linux/amd64" },
      cwd: "/host/work",
      root: "/host/repo",
      arch: "arm64",
      commit: null,
      tty: true,
    })
    expect(fromEnv.artifacts).toBe("/host/work/artifacts")
    expect(fromEnv.platform).toBe("linux/amd64")
    expect(fromEnv.vncPort).toBe(6080)
    expect(fromEnv.image).toBe("kilo-policy-lab:local")
    expect(fromEnv.volume).toBe("kilo-policy-lab-state")
    expect(fromEnv.tty).toBe(true)
  })

  test("builds container args with loopback VNC mapping, mounts, env, and rootful user", () => {
    const options = parseArgs([
      "--accept-consent",
      "--vnc-port",
      "6081",
      "--timeout",
      "7",
      "--license-file",
      "/host/lic",
      "--artifacts",
      "out",
      "--",
      "BIN-01-neutral",
    ])
    const config = resolveConfig(options, {
      env: {
        KILO_LAB_IMAGE: "kilo-policy-lab:test",
        KILO_LAB_STATE_VOLUME: "state-vol",
        KILO_LAB_VNC_FALLBACK_TIMEOUT: "9",
      },
      cwd: "/host/work",
      root: "/host/repo",
      arch: "arm64",
      commit: COMMIT,
      securityOptions: ["name=seccomp,profile=builtin"],
      tty: false,
    })
    const spec = {
      name: "lab-test",
      command: containerCommand(options),
      mounts: runMounts(config, { license: "/host/lic" }),
      env: containerEnv(options, config, { license: true }),
      ports: [{ host: config.vncPort, container: VNC_CONTAINER_PORT }],
    }
    const args = containerArgs(config, spec)
    expect(args.slice(0, 8)).toEqual([
      "run",
      "--rm",
      "--init",
      "--name",
      "lab-test",
      "--platform",
      "linux/arm64",
      "--user",
    ])
    expect(args).toContain("1000:1000")
    expect(args).toContain("state-vol:/state")
    expect(args).toContain("/host/repo:/work:ro")
    expect(args).toContain("/host/work/out:/work/packages/kilo-jetbrains/.artifacts")
    expect(args).toContain("/host/lic:/input/license.key:ro")
    expect(args).toContain("127.0.0.1:6081:6080")
    expect(args.join(" ")).toContain("KILO_LAB_VNC_HOST_PORT=6081")
    expect(args.join(" ")).toContain("KILO_LAB_VNC_FALLBACK_TIMEOUT=7")
    expect(args.join(" ")).toContain("KILO_LAB_LICENSE_FILE=/input/license.key")
    expect(args.join(" ")).toContain(`KILO_LAB_COMMIT=${COMMIT}`)
    expect(args.join(" ")).toContain("KILO_LAB_ARTIFACTS_HOST=/host/work/out")
    expect(args.slice(args.indexOf("kilo-policy-lab:test"))).toEqual([
      "kilo-policy-lab:test",
      "matrix",
      "--accept-consent",
      "--timeout",
      "7",
      "--",
      "BIN-01-neutral",
    ])
    const env = containerEnv(options, config, { license: true })
    expect(Object.values(env)).not.toContain("/host/lic")
  })

  test("forwards host fallback timeout env when --timeout is omitted", () => {
    const options = parseArgs(["--", "BIN-01-neutral"])
    const config = resolveConfig(options, {
      env: { KILO_LAB_VNC_FALLBACK_TIMEOUT: "9" },
      cwd: "/host/work",
      root: "/host/repo",
      commit: null,
    })
    expect(containerEnv(options, config)).toMatchObject({ KILO_LAB_VNC_FALLBACK_TIMEOUT: "9" })
    const explicit = parseArgs(["--timeout", "7"])
    expect(containerEnv(explicit, config)).toMatchObject({ KILO_LAB_VNC_FALLBACK_TIMEOUT: "7" })
  })

  test("omits --user on rootless daemons while preserving container UID metadata", () => {
    const options = parseArgs(["--", "BIN-01-neutral"])
    const config = resolveConfig(options, {
      env: {},
      cwd: "/host/work",
      root: "/host/repo",
      arch: "arm64",
      commit: null,
      securityOptions: ["name=rootless", "name=seccomp"],
      tty: false,
    })
    const args = containerArgs(config, {
      name: "lab-rootless",
      command: containerCommand(options),
      mounts: runMounts(config),
      ports: [{ host: config.vncPort, container: VNC_CONTAINER_PORT }],
    })
    expect(args).not.toContain("--user")
    expect(args).toContain("127.0.0.1:6080:6080")
    expect(args.join(" ")).toContain("matrix -- BIN-01-neutral")
    expect(args.join(" ")).not.toContain("KILO_LAB_LICENSE_FILE")
  })

  test("forwards commands for every wrapper operation", () => {
    expect(containerCommand(parseArgs(["matrix", "--zsh", "--accept-consent", "--", "SHELL"]))).toEqual([
      "matrix",
      "--zsh",
      "--accept-consent",
      "--",
      "SHELL",
    ])
    expect(containerCommand(parseArgs(["--zsh"]))).toEqual(["matrix", "--zsh", "--", ...ZSH_SCENARIO_SELECTORS])
    expect(containerCommand(parseArgs(["consent", "--auto", "--timeout", "5"]))).toEqual([
      "consent",
      "--accept-consent",
      "--timeout",
      "5",
    ])
    expect(containerCommand(parseArgs(["consent"]))).toEqual(["consent"])
    expect(containerCommand(parseArgs(["desktop", "--timeout", "5"]))).toEqual(["desktop", "--timeout", "5"])
    expect(containerCommand(parseArgs(["install", "--core-archive", "core.tgz"]))).toEqual([
      "install",
      "--kilo-zip",
      "/input/kilo.zip",
      "--core-archive",
      "/input/core.tar.gz",
    ])
    expect(containerCommand(parseArgs(["evidence"]))).toEqual(["evidence"])
    expect(containerCommand(parseArgs(["shell"]))).toEqual([])
  })
})

describe("JetBrains Docker lab wrapper inputs and execution", () => {
  test("selects or builds plugin ZIPs and reports actionable no-build errors", async () => {
    const root = tempRoot()
    try {
      const config = resolveConfig(parseArgs(["--kilo-zip", "explicit.zip"]), {
        root,
        cwd: root,
        env: {},
        commit: null,
      })
      const zip = distributionZip(root)
      expect(config.distributions).toBe(join(root, "packages/kilo-jetbrains/build/distributions"))
      expect(await resolvePluginZip(parseArgs(["--kilo-zip", zip]), config)).toBe(zip)
      expect(await resolvePluginZip(parseArgs(["--no-build"]), config)).toBe(zip)
      const rebuilt = { count: 0 }
      const rebuiltZip = await resolvePluginZip(parseArgs(["--no-build", "--build"]), config, {
        build: async () => {
          rebuilt.count += 1
          writeFileSync(zip, "rebuilt")
          return 0
        },
      })
      expect(rebuiltZip).toBe(zip)
      expect(rebuilt.count).toBe(1)
      expect(readFileSync(zip, "utf8")).toBe("rebuilt")
      const empty = resolveConfig(parseArgs(["--no-build"]), {
        root: join(root, "empty"),
        cwd: root,
        env: {},
        commit: null,
      })
      expect(String(await rejection(resolvePluginZip(parseArgs(["--no-build"]), empty)))).toContain(
        "Rerun without --no-build or pass --kilo-zip",
      )
      const builds = { count: 0 }
      const built = await resolvePluginZip(parseArgs([]), config, {
        build: async () => {
          builds.count += 1
          writeFileSync(zip, "built")
          return 0
        },
      })
      expect(built).toBe(zip)
      expect(builds.count).toBe(1)
      expect(String(await rejection(resolvePluginZip(parseArgs([]), config, { build: async () => 7 })))).toContain(
        "Plugin build failed with exit code 7",
      )
      expect(
        String(await rejection(resolvePluginZip(parseArgs(["--kilo-zip", join(root, "missing.zip")]), config))),
      ).toContain("Missing plugin ZIP")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("rejects unknown selectors and invalid licences before Docker", async () => {
    const calls: string[][] = []
    const runtime = fakeRuntime({ calls })
    const config = resolveConfig(parseArgs([]), { root: "/host/repo", cwd: "/host/work", env: {}, commit: null })
    const errors: string[] = []
    expect(await execute(parseArgs(["--list", "nope"]), config, { runtime, error: (m) => errors.push(m) })).toBe(2)
    expect(errors.at(-1)).toContain("Unknown scenario selector")
    errors.length = 0
    expect(
      await execute(parseArgs(["matrix", "--license-file", "/host/missing"]), config, {
        runtime,
        error: (m) => errors.push(m),
      }),
    ).toBe(2)
    expect(errors.at(-1)).toBe("Supplied license file does not exist")
    expect(calls).toHaveLength(0)
  })

  test("runs matrix with shared Docker args and propagates consent exit code 3", async () => {
    const root = tempRoot()
    try {
      const license = join(root, "license.key")
      writeFileSync(license, "ack")
      const calls: string[][] = []
      const runtime = fakeRuntime({
        calls,
        exec: (args) => {
          if (args[0] === "info") return { code: 0, stdout: '["name=seccomp,profile=builtin"]', stderr: "" }
          if (args[0] === "image" && args[1] === "inspect") return { code: 0, stdout: "linux/arm64", stderr: "" }
          if (args[0] === "run") return { code: 0, stdout: "", stderr: "" }
          return { code: 0, stdout: "", stderr: "" }
        },
        spawn: () => 3,
      })
      const options = parseArgs([
        "--accept-consent",
        "--vnc-port",
        "6099",
        "--license-file",
        license,
        "--artifacts",
        "out",
        "--",
        "BIN-01-neutral",
      ])
      const config = resolveConfig(options, {
        root,
        cwd: root,
        env: { KILO_LAB_STATE_VOLUME: "state-b2" },
        arch: "arm64",
        commit: COMMIT,
        tty: false,
      })
      const logs: string[] = []
      const errors: string[] = []
      const code = await execute(options, config, {
        runtime,
        log: (m) => logs.push(m),
        error: (m) => errors.push(m),
        build: async () => {
          throw new Error("build must not run for an installed volume")
        },
      })
      expect(code).toBe(3)
      expect(errors).toEqual([])
      expect(logs).toContain("VNC: http://127.0.0.1:6099/vnc.html?autoconnect=true&resize=off")
      const spawn = calls.find((call) => call[0] === "spawn")
      expect(spawn).toBeDefined()
      const args = spawn!.slice(1)
      expect(args).toContain("--platform")
      expect(args).toContain("linux/arm64")
      expect(args).toContain("1000:1000")
      expect(args).toContain("state-b2:/state")
      expect(args).toContain(`${root}:/work:ro`)
      expect(args).toContain(`${license}:/input/license.key:ro`)
      expect(args).toContain("127.0.0.1:6099:6080")
      expect(args.join(" ")).toContain("KILO_LAB_LICENSE_FILE=/input/license.key")
      expect(args.slice(args.indexOf("kilo-policy-lab:local"))).toEqual([
        "kilo-policy-lab:local",
        "matrix",
        "--accept-consent",
        "--",
        "BIN-01-neutral",
      ])
      expect(calls.some((call) => call[0] === "exec" && call[1] === "build")).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("--build rebuilds the plugin ZIP and reinstalls on an existing volume", async () => {
    const root = tempRoot()
    try {
      const zip = distributionZip(root)
      const calls: string[][] = []
      const runtime = fakeRuntime({
        calls,
        exec: (args) => {
          if (args[0] === "info") return { code: 0, stdout: '["name=seccomp"]', stderr: "" }
          if (args[0] === "image" && args[1] === "inspect") return { code: 0, stdout: "linux/arm64", stderr: "" }
          if (args[0] === "run") return { code: 0, stdout: "", stderr: "" }
          return { code: 0, stdout: "", stderr: "" }
        },
        spawn: () => 0,
      })
      const options = parseArgs(["--build", "--", "BIN-01-neutral"])
      const config = resolveConfig(options, {
        root,
        cwd: root,
        env: {},
        arch: "arm64",
        commit: COMMIT,
        tty: false,
      })
      const builds = { count: 0 }
      const code = await execute(options, config, {
        runtime,
        log: () => {},
        error: () => {},
        build: async () => {
          builds.count += 1
          writeFileSync(zip, "rebuilt-for-run")
          return 0
        },
      })
      expect(code).toBe(0)
      expect(builds.count).toBe(1)
      expect(readFileSync(zip, "utf8")).toBe("rebuilt-for-run")
      const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
      expect(spawned).toHaveLength(2)
      expect(spawned[0]).toContain("install")
      expect(spawned[0]!.join(" ")).toContain("/input/kilo.zip:ro")
      expect(spawned[1]!.slice(spawned[1]!.indexOf("kilo-policy-lab:local"))).toEqual([
        "kilo-policy-lab:local",
        "matrix",
        "--",
        "BIN-01-neutral",
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("--build installs before evidence and shell commands", async () => {
    for (const command of ["evidence", "shell"]) {
      const root = tempRoot()
      try {
        const zip = distributionZip(root)
        const calls: string[][] = []
        const runtime = fakeRuntime({
          calls,
          exec: (args) => {
            if (args[0] === "info") return { code: 0, stdout: '["name=seccomp"]', stderr: "" }
            if (args[0] === "image" && args[1] === "inspect") return { code: 0, stdout: "linux/arm64", stderr: "" }
            return { code: 0, stdout: "", stderr: "" }
          },
          spawn: () => 0,
        })
        const options = parseArgs([command, "--build"])
        const config = resolveConfig(options, {
          root,
          cwd: root,
          env: {},
          arch: "arm64",
          commit: COMMIT,
          tty: false,
        })
        const builds = { count: 0 }
        const code = await execute(options, config, {
          runtime,
          log: () => {},
          error: () => {},
          build: async () => {
            builds.count += 1
            writeFileSync(zip, "rebuilt")
            return 0
          },
        })
        expect(code).toBe(0)
        expect(builds.count).toBe(1)
        const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
        expect(spawned).toHaveLength(2)
        expect(spawned[0]).toContain("install")
        if (command === "evidence") expect(spawned[1]!.at(-1)).toBe("evidence")
        else expect(spawned[1]!.join(" ")).toContain("--entrypoint bash")
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  })

  test("auto-installs fresh volumes with the built ZIP and actionable no-build errors", async () => {
    const root = tempRoot()
    try {
      const calls: string[][] = []
      let probes = 0
      const runtime = fakeRuntime({
        calls,
        exec: (args) => {
          if (args[0] === "info") return { code: 0, stdout: '["name=seccomp"]', stderr: "" }
          if (args[0] === "image" && args[1] === "inspect") return { code: 0, stdout: "linux/arm64", stderr: "" }
          if (args[0] === "run") {
            probes += 1
            return { code: probes === 1 ? 1 : 0, stdout: "", stderr: "" }
          }
          return { code: 0, stdout: "", stderr: "" }
        },
        spawn: () => 0,
      })
      const options = parseArgs(["--", "BIN-01-neutral"])
      const config = resolveConfig(options, {
        root,
        cwd: root,
        env: {},
        arch: "arm64",
        commit: COMMIT,
        tty: false,
      })
      const builds = { count: 0 }
      const code = await execute(options, config, {
        runtime,
        log: () => {},
        error: () => {},
        build: async () => {
          builds.count += 1
          distributionZip(root)
          return 0
        },
      })
      expect(code).toBe(0)
      expect(builds.count).toBe(1)
      const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
      expect(spawned).toHaveLength(2)
      expect(spawned[0]).toContain("install")
      expect(spawned[0]!.join(" ")).toContain("/input/kilo.zip:ro")
      expect(spawned[1]!.slice(spawned[1]!.indexOf("kilo-policy-lab:local"))).toEqual([
        "kilo-policy-lab:local",
        "matrix",
        "--",
        "BIN-01-neutral",
      ])

      calls.length = 0
      const noBuild = parseArgs(["--no-build"])
      const errors: string[] = []
      const configNoBuild = resolveConfig(noBuild, {
        root: join(root, "missing"),
        cwd: root,
        env: {},
        arch: "arm64",
        commit: null,
        tty: false,
      })
      const missingRuntime = fakeRuntime({
        calls,
        exec: (args) => {
          if (args[0] === "info") return { code: 0, stdout: '["name=seccomp"]', stderr: "" }
          if (args[0] === "image" && args[1] === "inspect") return { code: 1, stdout: "", stderr: "No such image" }
          return { code: 0, stdout: "", stderr: "" }
        },
      })
      expect(
        await execute(noBuild, configNoBuild, {
          runtime: missingRuntime,
          error: (m) => errors.push(m),
          build: async () => {
            throw new Error("build must not run with --no-build")
          },
        }),
      ).toBe(2)
      expect(errors.at(-1)).toContain("--no-build")
      expect(calls.some((call) => call[0] === "spawn")).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("VNC helper contract", () => {
  test("parses ports and renders loopback noVNC URLs", () => {
    expect(VNC_CONTAINER_PORT).toBe(6080)
    expect(parseVncPort(undefined)).toBe(6080)
    expect(parseVncPort("6090")).toBe(6090)
    expect(() => parseVncPort("0")).toThrow("Invalid VNC port")
    expect(() => parseVncPort("70000")).toThrow("Invalid VNC port")
    expect(vncUrl()).toBe("http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=off")
    expect(vncUrl(6090)).toBe("http://127.0.0.1:6090/vnc.html?autoconnect=true&resize=off")
    expect(vncHostPort({ KILO_LAB_VNC_HOST_PORT: "6091", KILO_LAB_VNC_PORT: "6080" })).toBe(6091)
    expect(vncHostPort({ KILO_LAB_VNC_PORT: "6082" })).toBe(6082)
    expect(vncHostPort({})).toBe(6080)
    expect(vncBindHost({})).toBe("0.0.0.0")
    expect(vncBindHost({ KILO_LAB_VNC_BIND: "127.0.0.1" })).toBe("127.0.0.1")
    expect(() => vncBindHost({ KILO_LAB_VNC_BIND: "192.168.1.10" })).toThrow("Invalid VNC bind host")
  })

  test("maps errors to shared exit codes", () => {
    expect(errorCode(new UsageError("bad"))).toBe(2)
    expect(errorCode(new Error("failed"))).toBe(1)
  })
})

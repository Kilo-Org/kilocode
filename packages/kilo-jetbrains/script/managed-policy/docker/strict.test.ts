import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DockerCommandResult, DockerRuntime } from "../../../../kilo-e2e/src/docker"
import { createLabPackage, LAB_MANIFEST, sha256Text } from "./package"
import { containerCommand, execute, parseArgs, resolveConfig, runMounts, UsageError } from "./run"

const COMMIT = "a".repeat(40)
const ROOT = "kilo.jetbrains/lib/kilo.jetbrains-7.2.1.jar"
const FRONTEND = "kilo.jetbrains/lib/modules/kilo.jetbrains.frontend.jar"
const BACKEND = "kilo.jetbrains/lib/modules/kilo.jetbrains.backend.jar"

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

function manifest(target: "linux-arm64" | "linux-x64" = "linux-arm64") {
  return createLabPackage({
    target,
    plugin: { file: "kilo.jetbrains-7.2.1.zip", version: "7.2.1", sha256: sha256Text("plugin") },
    cli: {
      file: `kilo-7.11.3-${target}.tar.gz`,
      version: "7.11.3",
      sha256: sha256Text("cli-archive"),
      binarySha256: sha256Text("cli-binary"),
    },
    driver: {
      classpath: [
        { path: ROOT, sha256: sha256Text("root") },
        { path: FRONTEND, sha256: sha256Text("frontend") },
        { path: BACKEND, sha256: sha256Text("backend") },
      ],
    },
  })
}

function writePackage(dir: string, value = manifest()) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, value.plugin.file), "plugin")
  writeFileSync(join(dir, value.cli.file), "cli-archive")
  writeFileSync(join(dir, LAB_MANIFEST), JSON.stringify(value))
  return value
}

function strictConfig(root: string, packageDir: string, options = parseArgs(["matrix", "--package", packageDir, "--", "BIN-01-neutral"])) {
  return {
    options,
    config: resolveConfig(options, {
      root,
      cwd: root,
      env: {},
      arch: "arm64",
      commit: COMMIT,
      tty: false,
    }),
  }
}

describe("strict package wrapper parsing and mounts", () => {
  test("parses package build and strict execute options", () => {
    expect(parseArgs(["package", "--out", "dist/pkg", "--no-build"])).toMatchObject({
      command: "package",
      out: "dist/pkg",
      noBuild: true,
    })
    expect(parseArgs(["matrix", "--package", "dist/pkg", "--", "CFG"])).toMatchObject({
      command: "matrix",
      package: "dist/pkg",
      selectors: ["CFG"],
    })
    expect(() => parseArgs(["matrix", "--package", "dist/pkg", "--build"])).toThrow("--build is not allowed")
    expect(() => parseArgs(["install", "--package", "dist/pkg", "--kilo-zip", "x.zip"])).toThrow(
      "do not pass --kilo-zip",
    )
    expect(() => parseArgs(["shell", "--package", "dist/pkg"])).toThrow(UsageError)
  })

  test("forwards --package to container commands and mounts the package read-only", () => {
    expect(containerCommand(parseArgs(["install", "--package", "pkg"]))).toEqual([
      "install",
      "--package",
      "/input/package/manifest.json",
    ])
    expect(containerCommand(parseArgs(["consent", "--package", "pkg"]))).toEqual([
      "consent",
      "--package",
      "/input/package/manifest.json",
    ])
    expect(containerCommand(parseArgs(["matrix", "--package", "pkg", "--", "BIN-01-neutral"]))).toEqual([
      "matrix",
      "--package",
      "/input/package/manifest.json",
      "--",
      "BIN-01-neutral",
    ])
    const config = resolveConfig(parseArgs(["matrix", "--package", "pkg"]), {
      root: "/host/repo",
      cwd: "/host/work",
      env: {},
      commit: null,
    })
    expect(runMounts(config, { package: "/host/pkg" })).toContainEqual({
      source: "/host/pkg",
      target: "/input/package",
      readOnly: true,
    })
  })
})

describe("strict package execution", () => {
  test("rejects corrupt supplied artifacts and wrong targets before Docker or UI", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-strict-"))
    try {
      const pkg = join(root, "pkg")
      writePackage(pkg)
      writeFileSync(join(pkg, "kilo.jetbrains-7.2.1.zip"), "corrupt")
      const calls: string[][] = []
      const runtime = fakeRuntime({ calls })
      const corrupt = strictConfig(root, pkg)
      const errors: string[] = []
      const code = await execute(corrupt.options, corrupt.config, {
        runtime,
        error: (message) => errors.push(message),
      })
      expect(code).toBe(2)
      expect(errors.at(-1)).toContain("Plugin ZIP checksum mismatch")
      expect(calls).toHaveLength(0)

      const other = join(root, "wrong-target")
      writePackage(other, manifest("linux-x64"))
      calls.length = 0
      const wrong = strictConfig(root, other)
      const targetCode = await execute(wrong.options, wrong.config, {
        runtime,
        error: (message) => errors.push(message),
      })
      expect(targetCode).toBe(2)
      expect(errors.at(-1)).toContain("does not match requested platform")
      expect(calls).toHaveLength(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("installs a fresh profile then verifies before UI with build disabled", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-strict-fresh-"))
    try {
      const pkg = join(root, "pkg")
      writePackage(pkg)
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
      const { options, config } = strictConfig(root, pkg)
      const code = await execute(options, config, {
        runtime,
        log: () => {},
        error: () => {},
        build: async () => {
          throw new Error("strict execute must not build the plugin")
        },
      })
      expect(code).toBe(0)
      expect(calls.some((call) => call[0] === "exec" && call[1] === "build")).toBe(false)
      const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
      expect(spawned).toHaveLength(3)
      expect(spawned[0]!.join(" ")).toContain("/input/package:ro")
      expect(spawned[0]!.join(" ")).toContain("install --package /input/package/manifest.json")
      expect(spawned[1]!.join(" ")).toContain("verify --package /input/package/manifest.json")
      expect(spawned[2]!.join(" ")).toContain("matrix --package /input/package/manifest.json -- BIN-01-neutral")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("rejects stale installed evidence before UI actions", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-strict-stale-"))
    try {
      const pkg = join(root, "pkg")
      writePackage(pkg)
      const calls: string[][] = []
      const runtime = fakeRuntime({
        calls,
        exec: (args) => {
          if (args[0] === "info") return { code: 0, stdout: '["name=seccomp"]', stderr: "" }
          if (args[0] === "image" && args[1] === "inspect") return { code: 0, stdout: "linux/arm64", stderr: "" }
          if (args[0] === "run") return { code: 0, stdout: "", stderr: "" }
          return { code: 0, stdout: "", stderr: "" }
        },
        spawn: (args) => (args.includes("verify") ? 2 : 0),
      })
      const { options, config } = strictConfig(root, pkg)
      const errors: string[] = []
      const code = await execute(options, config, {
        runtime,
        log: () => {},
        error: (message) => errors.push(message),
      })
      expect(code).toBe(2)
      const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
      expect(spawned).toHaveLength(1)
      expect(spawned[0]!.join(" ")).toContain("verify --package /input/package/manifest.json")
      expect(calls.some((call) => call[0] === "spawn" && call.join(" ").includes("matrix"))).toBe(false)
      expect(errors).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("exports a package directory without building the plugin twice or touching state", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-package-run-"))
    try {
      const dir = join(root, "packages/kilo-jetbrains/build/distributions")
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, "kilo.jetbrains-7.2.1.zip"), "zip")
      const out = join(root, "out")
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
      const options = parseArgs(["package", "--out", out, "--no-build"])
      const config = resolveConfig(options, {
        root,
        cwd: root,
        env: {},
        arch: "arm64",
        commit: COMMIT,
        tty: false,
      })
      const code = await execute(options, config, {
        runtime,
        log: () => {},
        error: () => {},
        build: async () => {
          throw new Error("--no-build package must not build")
        },
      })
      expect(code).toBe(0)
      expect(calls.some((call) => call[0] === "exec" && call[1] === "build")).toBe(false)
      const spawned = calls.filter((call) => call[0] === "spawn").map((call) => call.slice(1))
      expect(spawned).toHaveLength(1)
      expect(spawned[0]!.join(" ")).toContain(`${out}:/output`)
      expect(spawned[0]!.join(" ")).toContain("package --kilo-zip /input/kilo.zip --out /output")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

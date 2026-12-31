import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { containerRunArgs } from "@kilocode/kilo-e2e/docker"
import { listManagedPolicyScenarios, ZSH_SCENARIO_SELECTORS } from "@kilocode/kilo-e2e/managed-policy/scenarios"
import {
  chosenSelectors,
  containerOptions,
  DRILL_ENTRIES,
  labImage,
  parseArgs,
  platformTarget,
  resolveSelection,
  UsageError,
  usage,
} from "../script/managed-policy/run"

describe("CLI/TUI managed-policy argument parsing", () => {
  test("parses documented flags and selectors after --", () => {
    expect(
      parseArgs([
        "--zsh",
        "--no-build",
        "--artifacts",
        "out",
        "--platform",
        "linux/amd64",
        "--",
        "BIN-01-neutral",
        "CFG-01-byok",
      ]),
    ).toEqual({
      help: false,
      list: false,
      drill: false,
      shell: "zsh",
      noBuild: true,
      artifacts: "out",
      platform: "linux/amd64",
      selectors: ["BIN-01-neutral", "CFG-01-byok"],
    })
  })

  test("supports equals values, list/help/drill flags, and bare selectors", () => {
    expect(parseArgs(["--list", "--artifacts=artifacts", "--platform=linux/arm64", "CFG"])).toEqual({
      help: false,
      list: true,
      drill: false,
      shell: "bash",
      noBuild: false,
      artifacts: "artifacts",
      platform: "linux/arm64",
      selectors: ["CFG"],
    })
    expect(parseArgs(["-h"])).toEqual({
      help: true,
      list: false,
      drill: false,
      shell: "bash",
      noBuild: false,
      selectors: [],
    })
    expect(parseArgs(["--drill"])).toMatchObject({ drill: true, shell: "bash", selectors: [] })
    expect(() => parseArgs(["--drill", "BIN-01-neutral"])).toThrow("--drill runs its fixed qualification cases")
    expect(() => parseArgs(["--drill", "--zsh"])).toThrow("--drill uses the bash lane only")
    for (const shell of ["sh", "dash", "ksh"] as const) {
      expect(parseArgs([`--${shell}`, "--list"])).toMatchObject({ shell, list: true })
    }
  })

  test("parses strict prebuilt and prepared helper flags", () => {
    expect(
      parseArgs(["--prebuilt", "/stage/bin", "--expected-sha256", "A".repeat(64), "--helpers=/stage/helpers"]),
    ).toEqual({
      help: false,
      list: false,
      drill: false,
      shell: "bash",
      noBuild: false,
      prebuilt: "/stage/bin",
      expectedSha256: "a".repeat(64),
      helpers: "/stage/helpers",
      selectors: [],
    })
    expect(parseArgs(["--no-build", "--expected-sha256", "b".repeat(64), "--helpers", "/stage"]))
      .toMatchObject({ noBuild: true, expectedSha256: "b".repeat(64), helpers: "/stage" })
  })

  test("rejects unknown options and missing flag values", () => {
    expect(() => parseArgs(["--bogus"])).toThrow(UsageError)
    expect(() => parseArgs(["--artifacts"])).toThrow("Missing value for --artifacts")
    expect(() => parseArgs(["--artifacts", "--list"])).toThrow("Missing value for --artifacts")
    expect(() => parseArgs(["--artifacts="])).toThrow("Missing value for --artifacts")
    expect(() => parseArgs(["--platform"])).toThrow("Missing value for --platform")
    expect(() => parseArgs(["--platform", "--list"])).toThrow("Missing value for --platform")
    expect(() => parseArgs(["--prebuilt"])).toThrow("Missing value for --prebuilt")
    expect(() => parseArgs(["--prebuilt", "--list"])).toThrow("Missing value for --prebuilt")
    expect(() => parseArgs(["--helpers"])).toThrow("Missing value for --helpers")
    expect(() => parseArgs(["--expected-sha256"])).toThrow("Missing value for --expected-sha256")
    expect(() => parseArgs(["--no-build", "--expected-sha256", "xyz"])).toThrow("Invalid --expected-sha256")
    expect(() => parseArgs(["--expected-sha256", "a".repeat(64)])).toThrow("--expected-sha256 requires")
    expect(() => parseArgs(["--prebuilt", "bin", "--no-build"])).toThrow("Use either --prebuilt or --no-build")
  })

  test("maps --platform aliases to Linux build and Docker targets", () => {
    for (const value of ["linux/arm64", "linux-arm64", "arm64"]) {
      expect(platformTarget(value)).toEqual({ arch: "arm64", target: "linux-arm64", platform: "linux/arm64" })
    }
    for (const value of ["linux/amd64", "linux-x64", "x64"]) {
      expect(platformTarget(value)).toEqual({ arch: "x64", target: "linux-x64", platform: "linux/amd64" })
    }
    expect(platformTarget(undefined).target).toBe(process.arch === "arm64" ? "linux-arm64" : "linux-x64")
    expect(() => platformTarget("windows/amd64")).toThrow(UsageError)
  })

  test("uses shared catalog and selector semantics for list and run selections", () => {
    expect(chosenSelectors({ selectors: [], shell: "bash" })).toEqual([])
    expect(chosenSelectors({ selectors: ["SHELL,BIN-04-"], shell: "bash" })).toEqual(["SHELL", "BIN-04-"])
    for (const shell of ["zsh", "sh", "dash", "ksh"] as const) {
      expect(chosenSelectors({ selectors: [], shell })).toEqual([...ZSH_SCENARIO_SELECTORS])
      const selection = resolveSelection({ selectors: [], shell })
      expect(selection).toHaveLength(11)
      expect(selection.map((row) => row.id)).toEqual(
        listManagedPolicyScenarios(ZSH_SCENARIO_SELECTORS).map((row) => row.id),
      )
      expect(resolveSelection({ selectors: ["SHELL"], shell }).every((row) => row.group === "SHELL")).toBe(true)
      expect(() => chosenSelectors({ selectors: ["SHELL", "  "], shell })).toThrow("empty token")
      expect(() => resolveSelection({ selectors: [""], shell })).toThrow(UsageError)
      expect(() => chosenSelectors({ selectors: ["SHELL,,BIN"], shell })).toThrow(UsageError)
    }

    const all = resolveSelection({ selectors: [], shell: "bash" })
    expect(all).toHaveLength(106)

    expect(resolveSelection({ selectors: ["BIN-01-neutral"], shell: "bash" }).map((row) => row.id)).toEqual([
      "BIN-01-neutral",
    ])
    const cfg = resolveSelection({ selectors: ["CFG"], shell: "bash" })
    expect(cfg).toHaveLength(18)
    expect(cfg.every((row) => row.group === "CFG")).toBe(true)
    expect(resolveSelection({ selectors: ["BIN-04-"], shell: "bash" }).map((row) => row.id)).toEqual(["BIN-04-ask"])

    expect(() => resolveSelection({ selectors: ["nope"], shell: "bash" })).toThrow(UsageError)
    expect(() => resolveSelection({ selectors: ["BIN-04"], shell: "bash" })).toThrow("Unknown scenario selector")
    expect(() => chosenSelectors({ selectors: [""], shell: "bash" })).toThrow(UsageError)
    expect(DRILL_ENTRIES.map((row) => row.id)).toEqual([
      "DRILL-ALLOW",
      "DRILL-DENY",
      "DRILL-MANUAL-ASK",
      "DRILL-RELOAD",
      "DRILL-FAILING-ASSERTION",
    ])
  })

  test("advertises the v2 command, flags, and exit codes in usage", () => {
    const text = usage()
    for (const expected of [
      "bun run e2e:cli",
      "bun script/managed-policy/run.ts",
      "--drill",
      "--list",
      "--zsh",
      "--sh",
      "--dash",
      "--ksh",
      "--no-build",
      "--prebuilt",
      "--expected-sha256",
      "--helpers",
      "--artifacts",
      "--platform",
      "dist/cli-<target>/bin/kilo2",
      "macOS/Linux/WSL2",
      "native Windows mount paths",
      "Exit codes: 0",
      "130 interrupted",
    ]) {
      expect(text).toContain(expected)
    }
  })
})

describe("CLI/TUI Docker lab image cache key", () => {
  test("keys the cached image by Docker context contents", () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-tui-image-"))
    try {
      writeFileSync(join(root, "Dockerfile"), "FROM scratch\n")
      const first = labImage(root)
      expect(first).toMatch(/^kilo-tui-policy-lab:[0-9a-f]{12}$/)
      expect(labImage(root)).toBe(first)
      writeFileSync(join(root, "Dockerfile"), "FROM scratch\nRUN echo changed\n")
      const changed = labImage(root)
      expect(changed).not.toBe(first)
      mkdirSync(join(root, "scripts"))
      writeFileSync(join(root, "scripts", "entry.sh"), "#!/bin/sh\n")
      expect(labImage(root)).not.toBe(changed)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("CLI/TUI shared Docker container options", () => {
  const base = () => ({
    artifactDir: "/tmp/artifacts/policy-demo",
    targetDir: "/tmp/cli/dist/cli-linux-arm64/bin",
    helperDir: "/tmp/artifacts/.helpers-demo",
    target: { arch: "arm64" as const, target: "linux-arm64" as const, platform: "linux/arm64" as const },
    image: "kilo-tui-policy-lab:local",
    name: "kilo-tui-policy-demo",
    shell: "bash" as const,
    drill: false,
    selectors: ["BIN-01-neutral", "CFG-01-byok"],
    binarySha: "a".repeat(64),
    helperDigests: { container: "1".repeat(64), mcp: "3".repeat(64) },
    commit: "b".repeat(40),
    securityOptions: ["name=seccomp"],
    uid: 501,
    gid: 20,
  })

  test("keeps CLI mounts read-only, artifacts writable, and preserves v2 lab environment", () => {
    const options = containerOptions(base())
    expect(options.mounts).toEqual([
      { source: "/tmp/cli/dist/cli-linux-arm64/bin", target: "/opt/kilo/bin", readOnly: true },
      { source: "/tmp/artifacts/policy-demo", target: "/artifacts" },
      { source: "/tmp/artifacts/.helpers-demo", target: "/artifacts/driver", readOnly: true },
    ])
    expect(options.env).toMatchObject({
      HOME: "/tmp/kilo-home",
      USERPROFILE: "/tmp/kilo-home",
      XDG_CONFIG_HOME: "/tmp/kilo-home/.config",
      XDG_DATA_HOME: "/tmp/kilo-home/.local/share",
      XDG_STATE_HOME: "/tmp/kilo-home/.local/state",
      XDG_CACHE_HOME: "/tmp/kilo-home/.cache",
      KILO_BIN: "/opt/kilo/bin/kilo2",
      KILO_DRILL: "0",
      KILO_ARTIFACTS: "/artifacts",
      KILO_HOST_ARTIFACTS: "/tmp/artifacts/policy-demo",
      KILO_MODE: "bash",
      KILO_SELECTORS: "BIN-01-neutral,CFG-01-byok",
      KILO_STDIO_MCP_FIXTURE: "/artifacts/driver/mcp-lifecycle-stdio.js",
      KILO_BINARY_SHA: "a".repeat(64),
      KILO_DRIVER_SHA: "1".repeat(64),
      KILO_MCP_SHA: "3".repeat(64),
      KILO_TARGET: "linux-arm64",
      KILO_PLATFORM: "linux/arm64",
      KILO_IMAGE: "kilo-tui-policy-lab:local",
      KILO_COMMIT: "b".repeat(40),
    })
    expect(options.env).not.toHaveProperty("KILO_SEED")
    expect(options.env).not.toHaveProperty("KILO_SEED_SHA")
    expect(options.command).toEqual(["bun", "/artifacts/driver/container.js"])
    const args = containerRunArgs(options)
    expect(args).toContain("--platform")
    expect(args[args.indexOf("--platform") + 1]).toBe("linux/arm64")
    expect(args).toContain("/tmp/cli/dist/cli-linux-arm64/bin:/opt/kilo/bin:ro")
    expect(args).toContain("/tmp/artifacts/policy-demo:/artifacts")
    expect(args).toContain("/tmp/artifacts/.helpers-demo:/artifacts/driver:ro")
    expect(containerOptions({ ...base(), drill: true }).env).toMatchObject({
      KILO_DRILL: "1",
      KILO_SELECTORS: "",
    })
  })

  test("uses host uid:gid on rootful daemons and omits --user on rootless daemons", () => {
    const rootful = containerRunArgs(containerOptions(base()))
    expect(rootful).toContain("--user")
    expect(rootful[rootful.indexOf("--user") + 1]).toBe("501:20")
    const rootless = containerRunArgs(
      containerOptions({
        ...base(),
        securityOptions: ["name=rootless"],
      }),
    )
    expect(rootless).not.toContain("--user")
    expect(
      containerOptions({
        ...base(),
        target: { arch: "x64", target: "linux-x64", platform: "linux/amd64" },
      }).env?.KILO_PLATFORM,
    ).toBe("linux/amd64")
    for (const shell of ["zsh", "sh", "dash", "ksh"] as const) {
      const mode = containerOptions({ ...base(), shell, commit: null })
      expect(mode.env?.KILO_MODE).toBe(shell)
      expect(mode.env?.KILO_COMMIT).toBeUndefined()
    }
  })
})

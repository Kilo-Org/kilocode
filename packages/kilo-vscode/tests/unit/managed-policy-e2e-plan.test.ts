import { describe, expect, it } from "bun:test"
import { DockerError } from "@kilocode/kilo-e2e/docker"
import { SetupError, UsageError } from "../../tests/managed-policy-e2e/errors"
import {
  assertTargetBinary,
  containerArgs,
  containerEnv,
  containerName,
  elfArch,
  imageBuildPlan,
  imageArgs,
  linuxBuildSteps,
  resolveTarget,
  VSCODE_COMMIT,
  VSCODE_SHA256,
  VSCODE_VERSION,
} from "../../tests/managed-policy-e2e/plan"

function elf(machine: number, options: { endian?: number; magic?: number[] } = {}): Uint8Array {
  const bytes = new Uint8Array(64)
  bytes.set(options.magic ?? [0x7f, 0x45, 0x4c, 0x46], 0)
  bytes[4] = 2
  bytes[5] = options.endian ?? 1
  bytes[6] = 1
  bytes[18] = machine & 0xff
  bytes[19] = (machine >> 8) & 0xff
  return bytes
}

describe("VS Code managed-policy target selection", () => {
  it("maps host architectures to Linux Docker targets", () => {
    expect(resolveTarget(undefined, "arm64")).toEqual({ arch: "arm64", target: "linux-arm64", platform: "linux/arm64" })
    expect(resolveTarget(undefined, "x64")).toEqual({ arch: "x64", target: "linux-x64", platform: "linux/amd64" })
  })

  it("honors --platform overrides such as linux/amd64 and aliases", () => {
    expect(resolveTarget("linux/amd64", "arm64").target).toBe("linux-x64")
    expect(resolveTarget("linux/arm64", "x64").platform).toBe("linux/arm64")
    expect(resolveTarget("x64", "arm64").platform).toBe("linux/amd64")
    expect(resolveTarget("arm64", "x64").target).toBe("linux-arm64")
  })

  it("rejects unsupported platforms and host architectures", () => {
    expect(() => resolveTarget("windows/amd64", "arm64")).toThrow(UsageError)
    expect(() => resolveTarget("linux/arm/v7", "arm64")).toThrow("Unsupported platform")
    try {
      resolveTarget(undefined, "ia32")
      throw new Error("expected unsupported architecture to throw")
    } catch (error) {
      expect(error).toBeInstanceOf(DockerError)
      expect((error as DockerError).code).toBe("plan")
    }
  })
})

describe("VS Code Linux-target build plan", () => {
  it("builds the Linux CLI, stages it, packages the extension, and packages a target VSIX", () => {
    const target = resolveTarget("linux/arm64", "arm64")
    const steps = linuxBuildSteps({
      target,
      opencodeDir: "/repo/packages/opencode",
      vscodeDir: "/repo/packages/kilo-vscode",
      vsix: "/artifacts/kilo-code-managed-policy.vsix",
    })
    expect(steps.map((step) => step.name)).toEqual(["build-cli", "stage-cli", "bundle-extension", "package-vsix"])

    const build = steps[0]!
    expect(build.command).toBe("bun")
    expect(build.args).toEqual(["run", "script/build.ts", "--target=linux-arm64"])
    expect(build.cwd).toBe("/repo/packages/opencode")
    expect(build.env.KILO_SKIP_BUNDLED_BWRAP).toBe("1")

    const stage = steps[1]!
    expect(stage.args).toEqual(["script/local-bin.ts", "--target=linux-arm64"])
    expect(stage.cwd).toBe("/repo/packages/kilo-vscode")
    expect(stage.env.KILO_SKIP_BUNDLED_BWRAP).toBe("1")

    const bundle = steps[2]!
    expect(bundle.args).toEqual(["run", "package"])
    expect(bundle.env).toMatchObject({ KILO_SKIP_BUNDLED_BWRAP: "1", KILO_LOCAL_BIN_TARGET: "linux-arm64" })

    const vsce = steps[3]!
    expect(vsce.command).toBe("bunx")
    expect(vsce.args).toEqual([
      "vsce",
      "package",
      "--no-dependencies",
      "--skip-license",
      "--target",
      "linux-arm64",
      "-o",
      "/artifacts/kilo-code-managed-policy.vsix",
    ])
    expect(vsce.env.npm_config_ignore_scripts).toBe("true")
  })

  it("selects the linux-x64 target for amd64 platforms", () => {
    const target = resolveTarget(undefined, "x64")
    expect(target.target).toBe("linux-x64")
    const [build, stage, , vsce] = linuxBuildSteps({
      target,
      opencodeDir: "/opencode",
      vscodeDir: "/vscode",
      vsix: "/out/kilo.vsix",
    })
    expect(build!.args).toContain("--target=linux-x64")
    expect(stage!.args).toContain("--target=linux-x64")
    expect(vsce!.args).toContain("linux-x64")
  })

  it("identifies ELF binaries for target architectures", () => {
    expect(elfArch(elf(0x3e))).toBe("x64")
    expect(elfArch(elf(0xb7))).toBe("arm64")
    expect(elfArch(elf(0x3e, { magic: [0, 0, 0, 0] }))).toBeUndefined()
    expect(elfArch(elf(0x3e, { endian: 2 }))).toBeUndefined()
    expect(elfArch(new Uint8Array([0x7f, 0x45]))).toBeUndefined()

    const arm = resolveTarget("linux/arm64", "arm64")
    expect(() => assertTargetBinary(elf(0xb7), arm)).not.toThrow()
    expect(() => assertTargetBinary(elf(0x3e), arm)).toThrow(SetupError)
    try {
      assertTargetBinary(elf(0x3e), arm)
    } catch (error) {
      expect((error as Error).message).toContain("Linux x64")
      expect((error as Error).message).toContain("linux-arm64")
    }
    expect(() => assertTargetBinary(new Uint8Array(32), arm)).toThrow("not a 64-bit little-endian Linux ELF")
  })
})

describe("VS Code Docker image and container arguments", () => {
  const target = resolveTarget("linux/arm64", "arm64")

  it("pins VS Code version and archive checksums in the image build", () => {
    const plan = imageBuildPlan({ target, dockerDir: "/repo/packages/kilo-vscode/tests/managed-policy-e2e/docker" })
    expect(plan.image).toBe(`kilo-vscode-policy-lab:${VSCODE_VERSION}`)
    expect(plan.platform).toBe("linux/arm64")
    expect(plan.dockerfile).toBe("/repo/packages/kilo-vscode/tests/managed-policy-e2e/docker/Dockerfile")
    expect(plan.buildArgs).toEqual({
      VSCODE_VERSION,
      VSCODE_SHA_ARM64: VSCODE_SHA256.arm64,
      VSCODE_SHA_X64: VSCODE_SHA256.x64,
    })

    const args = imageArgs({ target, dockerDir: "/repo/docker" })
    expect(args[0]).toBe("build")
    expect(args).toContain("--platform")
    expect(args[args.indexOf("--platform") + 1]).toBe("linux/arm64")
    expect(args).toContain("-f")
    expect(args[args.indexOf("-f") + 1]).toBe("/repo/docker/Dockerfile")
    expect(args[args.indexOf("--build-arg") + 1]).toBe(`VSCODE_VERSION=${VSCODE_VERSION}`)
    expect(args).toContain(`VSCODE_SHA_ARM64=${VSCODE_SHA256.arm64}`)
    expect(args).toContain(`VSCODE_SHA_X64=${VSCODE_SHA256.x64}`)
    expect(args).toContain(`kilo-vscode-policy-lab:${VSCODE_VERSION}`)
    expect(args.at(-1)).toBe("/repo/docker")
  })

  it("mounts artifacts read-write and the CLI read-only without publishing CDP", () => {
    const args = containerArgs({
      target,
      artifacts: "/tmp/artifacts",
      binDir: "/tmp/bin",
      name: "kilo-vscode-policy-test",
      env: containerEnv({
        target,
        hostArtifacts: "/tmp/artifacts",
        vsix: "/tmp/artifacts/kilo-code-managed-policy.vsix",
        cliSha: "a".repeat(64),
        vsixSha: "b".repeat(64),
        commit: "c".repeat(40),
        selectors: ["BIN-01-neutral", "CFG-01-byok"],
        allowBlocked: false,
      }),
      securityOptions: ["name=seccomp", "name=cgroupns"],
      uid: 501,
      gid: 20,
    })
    expect(args.slice(0, 4)).toEqual(["run", "--rm", "--init", "--name"])
    expect(args[args.indexOf("--name") + 1]).toBe("kilo-vscode-policy-test")
    expect(args[args.indexOf("--platform") + 1]).toBe("linux/arm64")
    expect(args[args.indexOf("--user") + 1]).toBe("501:20")
    expect(args).toContain("/tmp/artifacts:/artifacts")
    expect(args).toContain("/tmp/bin:/opt/kilo/bin:ro")
    expect(args).not.toContain("-p")
    expect(args).not.toContain("--publish")
    expect(args[args.indexOf("-w") + 1]).toBe("/artifacts")
    expect(args.slice(-3)).toEqual([`kilo-vscode-policy-lab:${VSCODE_VERSION}`, "bun", "/artifacts/driver/driver.js"])
    expect(args[args.indexOf("--env") + 1]).toBe("KILO_E2E_TARGET=linux-arm64")
    expect(args).toContain("KILO_E2E_HOST_ARTIFACTS=/tmp/artifacts")
    expect(args).toContain("KILO_E2E_EXPECTED_VSCODE_VERSION=" + VSCODE_VERSION)
    expect(args).toContain("KILO_E2E_EXPECTED_VSCODE_COMMIT=" + VSCODE_COMMIT)
    expect(args).toContain("KILO_E2E_SELECTORS=BIN-01-neutral,CFG-01-byok")
    expect(args).toContain("KILO_E2E_ALLOW_BLOCKED=0")
  })

  it("omits --user for rootless or userns-mapped daemons", () => {
    const base = {
      target,
      artifacts: "/tmp/artifacts",
      binDir: "/tmp/bin",
      name: "kilo-vscode-policy-test",
      env: {},
      uid: 501,
      gid: 20,
    }
    expect(containerArgs({ ...base, securityOptions: ["name=seccomp", "name=rootless"] })).not.toContain("--user")
    expect(containerArgs({ ...base, securityOptions: ["name=seccomp", "name=userns"] })).not.toContain("--user")
    expect(containerArgs({ ...base, securityOptions: ["name=seccomp"] })).toContain("--user")
  })

  it("sanitizes container names", () => {
    const name = containerName("123 pid/??:abc def")
    expect(name.startsWith("kilo-vscode-policy-")).toBe(true)
    expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/)
    expect(containerName("")).toBe("kilo-vscode-policy-run")
  })
})

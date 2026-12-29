import { describe, expect, it } from "bun:test"
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DockerError } from "@kilocode/kilo-e2e/docker"
import { SetupError, UsageError } from "../../tests/managed-policy-e2e/errors"
import {
  assertDockerHost,
  assertTargetBinary,
  containerArgs,
  containerEnv,
  containerName,
  elfArch,
  executeContainerArgs,
  imageBuildPlan,
  imageArgs,
  linuxBuildSteps,
  prepareArtifactsRoot,
  resolveTarget,
  VSCODE_IMAGE,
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

  it("rejects Windows hosts with a native fallback hint", () => {
    expect(() => assertDockerHost("win32")).toThrow(UsageError)
    try {
      assertDockerHost("win32")
    } catch (error) {
      expect((error as Error).message).toContain("--native")
    }
    expect(() => assertDockerHost("darwin")).not.toThrow()
    expect(() => assertDockerHost("linux")).not.toThrow()
  })

  it("validates and secures the artifact directory", () => {
    const parent = mkdtempSync(join(tmpdir(), "kilo-artifacts-test-"))
    try {
      const fresh = join(parent, "fresh")
      const resolved = prepareArtifactsRoot(fresh)
      expect(resolved).toBe(realpathSync(fresh))
      const stat = lstatSync(fresh)
      expect(stat.isDirectory()).toBe(true)
      if (process.platform !== "win32") expect(stat.mode & 0o077).toBe(0)

      const existing = join(parent, "existing")
      mkdirSync(existing)
      chmodSync(existing, 0o755)
      expect(prepareArtifactsRoot(existing)).toBe(realpathSync(existing))

      if (process.platform !== "win32") {
        const writable = join(parent, "writable")
        mkdirSync(writable)
        chmodSync(writable, 0o777)
        expect(() => prepareArtifactsRoot(writable)).toThrow("group- or world-writable")

        const target = join(parent, "target")
        mkdirSync(target)
        const link = join(parent, "link")
        symlinkSync(target, link, "dir")
        expect(() => prepareArtifactsRoot(link)).toThrow("must not be a symlink")
      }
    } finally {
      rmSync(parent, { recursive: true, force: true })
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
      image: `sha256:${"e".repeat(64)}`,
      artifacts: "/tmp/artifacts",
      binDir: "/tmp/bin",
      name: "kilo-vscode-policy-test",
      env: containerEnv({
        target,
        hostArtifacts: "/tmp/artifacts",
        vsix: "/tmp/artifacts/kilo-code-managed-policy.vsix",
        cliSha: "a".repeat(64),
        vsixSha: "b".repeat(64),
        driverSha: "d".repeat(64),
        imageSha: "e".repeat(64),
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
    expect(args[args.indexOf("--network") + 1]).toBe("none")
    expect(args).toContain("--cap-drop")
    expect(args[args.indexOf("--cap-drop") + 1]).toBe("ALL")
    expect(args[args.indexOf("--security-opt") + 1]).toBe("no-new-privileges")
    expect(args[args.indexOf("--user") + 1]).toBe("501:20")
    expect(args).toContain("/tmp/artifacts:/artifacts")
    expect(args).toContain("/tmp/bin:/opt/kilo/bin:ro")
    expect(args).not.toContain("-p")
    expect(args).not.toContain("--publish")
    expect(args[args.indexOf("-w") + 1]).toBe("/")
    expect(args.slice(-4)).toEqual([`sha256:${"e".repeat(64)}`, "bun", "--no-env-file", "/artifacts/driver/driver.js"])
    expect(args[args.indexOf("--env") + 1]).toBe("KILO_E2E_TARGET=linux-arm64")
    expect(args).toContain("KILO_E2E_HOST_ARTIFACTS=/tmp/artifacts")
    expect(args).toContain("KILO_E2E_EXPECTED_VSCODE_VERSION=" + VSCODE_VERSION)
    expect(args).toContain("KILO_E2E_EXPECTED_VSCODE_COMMIT=" + VSCODE_COMMIT)
    expect(args).toContain("KILO_E2E_EXPECTED_VSCODE_SHA=" + VSCODE_SHA256.arm64)
    expect(args).toContain("KILO_E2E_SELECTORS=BIN-01-neutral,CFG-01-byok")
    expect(args).toContain("KILO_E2E_ALLOW_BLOCKED=0")
    expect(args).toContain("KILO_E2E_EXPECTED_DRIVER_SHA=" + "d".repeat(64))
    expect(args).toContain("KILO_E2E_EXPECTED_IMAGE_SHA=" + "e".repeat(64))
    expect(args).toContain("KILO_E2E_HOST_VSIX=/tmp/artifacts/kilo-code-managed-policy.vsix")
    expect(args.some((value) => value.startsWith("KILO_E2E_SESSION="))).toBe(false)
  })

  it("mounts packaged inputs read-only for execute mode without publishing CDP", () => {
    const args = executeContainerArgs({
      target,
      image: `sha256:${"e".repeat(64)}`,
      inputs: "/tmp/inputs",
      artifacts: "/tmp/artifacts",
      name: "kilo-vscode-policy-execute",
      driverEntry: "/inputs/driver/driver.js",
      env: containerEnv({
        target,
        hostArtifacts: "/tmp/artifacts",
        vsix: "/tmp/inputs/kilo-code-managed-policy.vsix",
        containerVsix: "/inputs/kilo-code-managed-policy.vsix",
        hostVsix: "/tmp/inputs/kilo-code-managed-policy.vsix",
        cli: "/inputs/kilo",
        driverDir: "/inputs/driver",
        cliSha: "a".repeat(64),
        vsixSha: "b".repeat(64),
        driverSha: "d".repeat(64),
        imageSha: "e".repeat(64),
        commit: "c".repeat(40),
        selectors: [],
        allowBlocked: false,
        session: "workbench-input",
      }),
      securityOptions: ["name=seccomp"],
      uid: 501,
      gid: 20,
    })
    expect(args).toContain("/tmp/artifacts:/artifacts")
    expect(args).toContain("/tmp/inputs:/inputs:ro")
    expect(args).not.toContain("/opt/kilo/bin:ro")
    expect(args).not.toContain("-p")
    expect(args[args.indexOf("-w") + 1]).toBe("/")
    expect(args.slice(-4)).toEqual([`sha256:${"e".repeat(64)}`, "bun", "--no-env-file", "/inputs/driver/driver.js"])
    expect(args).toContain("KILO_E2E_VSIX=/inputs/kilo-code-managed-policy.vsix")
    expect(args).toContain("KILO_E2E_CLI=/inputs/kilo")
    expect(args).toContain("KILO_E2E_DRIVER_DIR=/inputs/driver")
    expect(args).toContain("KILO_E2E_SEED=/inputs/driver/seed-needs-organization.js")
    expect(args).toContain("KILO_E2E_MCP_FIXTURE=/inputs/driver/mcp-lifecycle-stdio.js")
    expect(args).toContain("KILO_E2E_HOST_VSIX=/tmp/inputs/kilo-code-managed-policy.vsix")
    expect(args).toContain("KILO_E2E_SESSION=workbench-input")
  })

  it("passes the target-specific VS Code archive digest for amd64", () => {
    const amd = resolveTarget("linux/amd64", "arm64")
    const env = containerEnv({
      target: amd,
      hostArtifacts: "/tmp/artifacts",
      vsix: "/tmp/artifacts/kilo-code-managed-policy.vsix",
      cliSha: "a".repeat(64),
      vsixSha: "b".repeat(64),
      driverSha: "d".repeat(64),
      imageSha: "e".repeat(64),
      commit: "c".repeat(40),
      selectors: [],
      allowBlocked: true,
    })
    expect(env.KILO_E2E_EXPECTED_VSCODE_SHA).toBe(VSCODE_SHA256.x64)
    expect(env.KILO_E2E_ALLOW_BLOCKED).toBe("1")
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

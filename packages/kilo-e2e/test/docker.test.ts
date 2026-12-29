import { describe, expect, test } from "bun:test"
import {
  bunDockerRuntime,
  containerCleanupArgs,
  containerRunArgs,
  containerUser,
  dockerPreflight,
  dockerTarget,
  DockerError,
  ensureDockerImage,
  imageBuildArgs,
  imageIdentityArgs,
  imageInspectArgs,
  imagePlatformMatches,
  inspectDockerImage,
  isMappedUserns,
  parseImageIdentity,
  parseSecurityOptions,
  requireDocker,
  runContainer,
  type DockerCommandOptions,
  type DockerCommandResult,
  type DockerRuntime,
  type DockerSignal,
} from "../src/docker"

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("expected the promise to reject")
}

function harness(
  options: {
    exit?: number | Promise<number>
    exec?: (args: string[], opts?: DockerCommandOptions) => Promise<DockerCommandResult>
    spawnError?: Error
  } = {},
) {
  const spawned: string[][] = []
  const killed: (DockerSignal | "SIGKILL" | number | undefined)[] = []
  const handlers = new Map<DockerSignal, Set<() => void>>()
  const runtime: DockerRuntime = {
    async exec(args, opts) {
      if (options.exec) return options.exec(args, opts)
      return { code: 0, stdout: "", stderr: "" }
    },
    spawn(args) {
      spawned.push(args)
      if (options.spawnError) throw options.spawnError
      const value = options.exit ?? 0
      return {
        exited: typeof value === "number" ? Promise.resolve(value) : value,
        kill: (signal) => {
          killed.push(signal)
        },
      }
    },
    signals: {
      on(signal, handler) {
        const set = handlers.get(signal) ?? new Set()
        set.add(handler)
        handlers.set(signal, set)
      },
      off(signal, handler) {
        handlers.get(signal)?.delete(handler)
      },
    },
  }
  return {
    runtime,
    spawned,
    killed,
    handlers,
    emit(signal: DockerSignal) {
      for (const handler of handlers.get(signal) ?? []) handler()
    },
  }
}

describe("docker target and user", () => {
  test("maps native architectures to Linux targets and Docker platforms", () => {
    expect(dockerTarget("arm64")).toEqual({ arch: "arm64", target: "linux-arm64", platform: "linux/arm64" })
    expect(dockerTarget("x64")).toEqual({ arch: "x64", target: "linux-x64", platform: "linux/amd64" })
    expect(() => dockerTarget("ia32")).toThrow(DockerError)
  })

  test("parses security options and detects userns/rootless daemons", () => {
    expect(parseSecurityOptions('["name=seccomp,profile=builtin","name=rootless"]')).toEqual([
      "name=seccomp,profile=builtin",
      "name=rootless",
    ])
    expect(parseSecurityOptions("name=seccomp name=userns")).toEqual(["name=seccomp", "name=userns"])
    expect(parseSecurityOptions("")).toEqual([])
    expect(isMappedUserns(["name=seccomp", "name=rootless"])).toBe(true)
    expect(isMappedUserns("name=userns")).toBe(true)
    expect(isMappedUserns(["name=seccomp"])).toBe(false)
    expect(isMappedUserns(undefined)).toBe(false)
  })

  test("uses host uid:gid only on rootful daemons", () => {
    expect(containerUser({ securityOptions: ["name=seccomp"], uid: 501, gid: 20 })).toBe("501:20")
    expect(containerUser({ securityOptions: ["name=rootless"], uid: 501, gid: 20 })).toBeUndefined()
    expect(containerUser({ securityOptions: ["name=userns"], uid: 501, gid: 20 })).toBeUndefined()
    expect(containerUser({ securityOptions: ["name=seccomp"], uid: 501 })).toBeUndefined()
    expect(containerUser({ securityOptions: ["name=seccomp"] })).toBeUndefined()
    expect(() => containerUser({ securityOptions: ["name=seccomp"], uid: -1, gid: 20 })).toThrow(DockerError)
  })
})

describe("docker argument assembly", () => {
  test("assembles container run arguments in a deterministic order", () => {
    expect(
      containerRunArgs({
        image: "kilo:local",
        name: "kilo-test",
        platform: "linux/arm64",
        mounts: [
          { source: "/tmp/repo", target: "/work", readOnly: true },
          { source: "/tmp/out", target: "/artifacts" },
        ],
        ports: [
          { host: 6080, container: 6080 },
          { host: 6335, container: 6335, hostIp: "::1" },
        ],
        env: { HOME: "/tmp/home", SKIP: undefined, VALUE: "a=b" },
        labels: { "kilo.kind": "test" },
        workdir: "/work",
        entrypoint: "/bin/sh",
        interactive: true,
        tty: true,
        securityOptions: ["name=seccomp"],
        uid: 501,
        gid: 20,
        command: ["-c", "echo hi"],
      }),
    ).toEqual([
      "run",
      "--rm",
      "--init",
      "--name",
      "kilo-test",
      "--platform",
      "linux/arm64",
      "--user",
      "501:20",
      "-v",
      "/tmp/repo:/work:ro",
      "-v",
      "/tmp/out:/artifacts",
      "-p",
      "127.0.0.1:6080:6080",
      "-p",
      "[::1]:6335:6335",
      "--env",
      "HOME=/tmp/home",
      "--env",
      "VALUE=a=b",
      "--label",
      "kilo.kind=test",
      "-w",
      "/work",
      "--entrypoint",
      "/bin/sh",
      "-i",
      "-t",
      "kilo:local",
      "-c",
      "echo hi",
    ])
  })

  test("emits network, capability, and security option flags", () => {
    expect(
      containerRunArgs({
        image: "kilo:local",
        network: "none",
        capDrop: ["ALL"],
        securityOpt: ["no-new-privileges"],
      }),
    ).toEqual([
      "run",
      "--rm",
      "--init",
      "--network",
      "none",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "kilo:local",
    ])
    expect(() => containerRunArgs({ image: "img", network: "bad network" })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", capDrop: ["ALL;rm"] })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", securityOpt: [""] })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", securityOpt: ["--privileged"] })).toThrow(DockerError)
  })

  test("omits user on rootless daemons and honors explicit overrides", () => {
    const rootless = containerRunArgs({
      image: "kilo:local",
      securityOptions: ["name=rootless"],
      uid: 501,
      gid: 20,
    })
    expect(rootless).not.toContain("--user")
    const explicit = containerRunArgs({ image: "kilo:local", user: "1000:1000", uid: 501, gid: 20 })
    expect(explicit).toContain("--user")
    expect(explicit[explicit.indexOf("--user") + 1]).toBe("1000:1000")
    const minimal = containerRunArgs({ image: "kilo:local", remove: false, init: false })
    expect(minimal).toEqual(["run", "kilo:local"])
  })

  test("rejects invalid container plans before spawning Docker", () => {
    expect(() => containerRunArgs({ image: "" })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", mounts: [{ source: "", target: "/work" }] })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", mounts: [{ source: "/tmp/a", target: "relative" }] })).toThrow(
      DockerError,
    )
    expect(() => containerRunArgs({ image: "img", mounts: [{ source: "C:\\tmp\\a", target: "/work" }] })).toThrow(
      DockerError,
    )
    expect(() =>
      containerRunArgs({ image: "img", ports: [{ host: 6080, container: 6080, hostIp: "0.0.0.0" }] }),
    ).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", ports: [{ host: 0, container: 6080 }] })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", ports: [{ host: 6080, container: 70000 }] })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", env: { "BAD-NAME": "1" } })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", name: "bad name" })).toThrow(DockerError)
    expect(() => containerRunArgs({ image: "img", labels: { "": "x" } })).toThrow(DockerError)
  })

  test("assembles image build, inspect, and cleanup arguments", () => {
    expect(
      imageBuildArgs({
        image: "kilo-policy-lab:local",
        context: "/tmp/context",
        platform: "linux/arm64",
        dockerfile: "/tmp/context/Dockerfile",
        pull: true,
        buildArgs: { IDEA_VERSION: "2026.1", SKIP: undefined },
        labels: { "kilo.e2e": "managed-policy" },
        cacheFrom: ["type=registry,ref=kilo/cache:arm64"],
        cacheTo: "type=inline",
      }),
    ).toEqual([
      "build",
      "--platform",
      "linux/arm64",
      "--pull",
      "-f",
      "/tmp/context/Dockerfile",
      "--build-arg",
      "IDEA_VERSION=2026.1",
      "--label",
      "kilo.e2e=managed-policy",
      "--cache-from",
      "type=registry,ref=kilo/cache:arm64",
      "--cache-to",
      "type=inline",
      "-t",
      "kilo-policy-lab:local",
      "/tmp/context",
    ])
    expect(() => imageBuildArgs({ image: "", context: "/tmp" })).toThrow(DockerError)
    expect(() => imageBuildArgs({ image: "img", context: "" })).toThrow(DockerError)
    expect(imageInspectArgs("kilo-policy-lab:local")).toEqual([
      "image",
      "inspect",
      "--format",
      "{{.Os}}/{{.Architecture}}",
      "kilo-policy-lab:local",
    ])
    expect(imagePlatformMatches("linux/arm64\n", "linux/arm64")).toBe(true)
    expect(imagePlatformMatches("linux/arm64", undefined)).toBe(true)
    expect(imagePlatformMatches("linux/arm64", "linux/arm64/v8")).toBe(true)
    expect(imagePlatformMatches("linux/amd64", "linux/arm64")).toBe(false)
    expect(imagePlatformMatches("", "linux/arm64")).toBe(false)
    expect(containerCleanupArgs("kilo-test")).toEqual(["rm", "-f", "kilo-test"])
    expect(() => imageInspectArgs("")).toThrow(DockerError)
    expect(() => containerCleanupArgs("")).toThrow(DockerError)
  })
})

describe("docker image identity", () => {
  const digest = "a".repeat(64)

  test("inspects digest and platform without building", () => {
    expect(imageIdentityArgs("kilo:local")).toEqual([
      "image",
      "inspect",
      "--format",
      "{{.Id}}|{{.Os}}/{{.Architecture}}",
      "kilo:local",
    ])
    expect(() => imageIdentityArgs("")).toThrow(DockerError)
    expect(parseImageIdentity(`sha256:${digest}|linux/arm64`)).toEqual({ digest, platform: "linux/arm64" })
    expect(parseImageIdentity(`${digest}|linux/amd64\n`)).toEqual({ digest, platform: "linux/amd64" })
    expect(parseImageIdentity(`not-a-digest|linux/arm64`)).toBeUndefined()
    expect(parseImageIdentity(`sha256:${digest}|`)).toBeUndefined()
    expect(parseImageIdentity("")).toBeUndefined()
  })

  test("returns undefined when the image is unavailable and parses successful inspect output", async () => {
    const missing: string[][] = []
    expect(
      await inspectDockerImage("kilo:missing", {
        async exec(args) {
          missing.push(args)
          return { code: 1, stdout: "", stderr: "No such image" }
        },
      }),
    ).toBeUndefined()
    expect(missing[0]).toEqual(imageIdentityArgs("kilo:missing"))

    const found = await inspectDockerImage("kilo:local", {
      async exec() {
        return { code: 0, stdout: `sha256:${digest}|linux/arm64\n`, stderr: "" }
      },
    })
    expect(found).toEqual({ digest, platform: "linux/arm64" })
  })
})

describe("docker preflight and image cache", () => {
  test("reports a rootful daemon with its security options", async () => {
    const seen: string[][] = []
    const result = await dockerPreflight({
      async exec(args, opts) {
        seen.push(args)
        expect(opts?.capture).toBe(true)
        return { code: 0, stdout: '["name=seccomp,profile=builtin"]', stderr: "" }
      },
    })
    expect(result).toEqual({
      available: true,
      rootless: false,
      securityOptions: ["name=seccomp,profile=builtin"],
    })
    expect(seen).toEqual([["info", "--format", "{{json .SecurityOptions}}"]])
  })

  test("reports unavailable Docker with an actionable error", async () => {
    const runtime = {
      async exec() {
        return { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" }
      },
    }
    const result = await dockerPreflight(runtime)
    expect(result.available).toBe(false)
    expect(result.error).toContain("Cannot connect")
    const error = await failure(requireDocker(runtime))
    if (!(error instanceof DockerError)) throw new Error("expected DockerError")
    expect(error.message).toMatch(/Install or start Docker/)
  })

  test("converts runtime exec failures into structured Docker errors", async () => {
    const throwing = {
      async exec(): Promise<DockerCommandResult> {
        throw new Error("spawn docker ENOENT")
      },
    }
    expect(await dockerPreflight(throwing)).toEqual({
      available: false,
      rootless: false,
      securityOptions: [],
      error: "spawn docker ENOENT",
    })
    const dockerError = await failure(requireDocker(throwing))
    if (!(dockerError instanceof DockerError)) throw new Error("expected DockerError")
    expect(dockerError.code).toBe("unavailable")
    expect(dockerError.message).toContain("spawn docker ENOENT")
    const imageError = await failure(ensureDockerImage({ image: "kilo:local", context: "/tmp/ctx" }, throwing))
    if (!(imageError instanceof DockerError)) throw new Error("expected DockerError")
    expect(imageError.code).toBe("build")
    expect(imageError.message).toContain("spawn docker ENOENT")
  })

  test("reuses an existing image and builds on cache miss, platform mismatch, or force", async () => {
    const calls: { args: string[]; opts?: DockerCommandOptions }[] = []
    const inspectHit = await ensureDockerImage(
      { image: "kilo:local", context: "/tmp/ctx", platform: "linux/arm64" },
      {
        async exec(args, opts) {
          calls.push({ args, opts })
          return { code: 0, stdout: "linux/arm64\n", stderr: "" }
        },
      },
    )
    expect(inspectHit).toEqual({ image: "kilo:local", built: false })
    expect(calls[0]?.args).toEqual(imageInspectArgs("kilo:local"))
    expect(calls[0]?.opts).toEqual({ capture: true })

    const buildCalls: { args: string[]; opts?: DockerCommandOptions }[] = []
    const built = await ensureDockerImage(
      { image: "kilo:local", context: "/tmp/ctx", platform: "linux/amd64" },
      {
        async exec(args, opts) {
          buildCalls.push({ args, opts })
          if (args[0] === "image") return { code: 1, stdout: "", stderr: "No such image" }
          return { code: 0, stdout: "", stderr: "" }
        },
      },
    )
    expect(built).toEqual({ image: "kilo:local", built: true })
    expect(buildCalls[0]?.args).toEqual(imageInspectArgs("kilo:local"))
    expect(buildCalls[1]?.args).toEqual(
      imageBuildArgs({ image: "kilo:local", context: "/tmp/ctx", platform: "linux/amd64" }),
    )
    expect(buildCalls[1]?.opts).toBeUndefined()

    const mismatchCalls: string[][] = []
    const mismatched = await ensureDockerImage(
      { image: "kilo:local", context: "/tmp/ctx", platform: "linux/arm64" },
      {
        async exec(args) {
          mismatchCalls.push(args)
          if (args[0] === "image") return { code: 0, stdout: "linux/amd64\n", stderr: "" }
          return { code: 0, stdout: "", stderr: "" }
        },
      },
    )
    expect(mismatched).toEqual({ image: "kilo:local", built: true })
    expect(mismatchCalls.map((args) => args[0])).toEqual(["image", "build"])

    const forced: string[][] = []
    const forceBuilt = await ensureDockerImage(
      { image: "kilo:local", context: "/tmp/ctx", force: true },
      {
        async exec(args) {
          forced.push(args)
          return { code: 0, stdout: "", stderr: "" }
        },
      },
    )
    expect(forceBuilt.built).toBe(true)
    expect(forced).toHaveLength(1)
    expect(forced[0]?.[0]).toBe("build")

    const buildError = await failure(
      ensureDockerImage(
        { image: "kilo:local", context: "/tmp/ctx", force: true },
        {
          async exec() {
            return { code: 1, stdout: "", stderr: "boom" }
          },
        },
      ),
    )
    if (!(buildError instanceof DockerError)) throw new Error("expected DockerError")
    expect(buildError.message).toMatch(/Docker image build failed/)
  })
})

describe("docker container lifecycle", () => {
  test("propagates container exit codes without running cleanup", async () => {
    for (const code of [0, 1, 2, 3]) {
      const testHarness = harness({ exit: code })
      const cleaned: string[][] = []
      const result = await runContainer(
        { image: "kilo:local", name: "kilo-test" },
        {
          ...testHarness.runtime,
          async exec(args) {
            cleaned.push(args)
            return { code: 0, stdout: "", stderr: "" }
          },
        },
      )
      expect(result).toEqual({ code, interrupted: false, cleanup: { status: "clean" } })
      expect(testHarness.spawned).toEqual([containerRunArgs({ image: "kilo:local", name: "kilo-test" })])
      expect(cleaned).toEqual([])
      expect(testHarness.handlers.get("SIGINT")?.size ?? 0).toBe(0)
      expect(testHarness.handlers.get("SIGTERM")?.size ?? 0).toBe(0)
    }
  })

  test("reports skipped cleanup when --rm is disabled", async () => {
    const testHarness = harness({ exit: 0 })
    const result = await runContainer({ image: "kilo:local", remove: false }, testHarness.runtime)
    expect(result.cleanup).toEqual({
      status: "skipped",
      detail: "Container retained because --rm is disabled",
    })
  })

  test("forwards SIGINT/SIGTERM to cleanup and returns interrupted exit 130", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const deferred = Promise.withResolvers<number>()
      const cleaned: string[][] = []
      const testHarness = harness({
        exit: deferred.promise,
        async exec(args) {
          cleaned.push(args)
          return { code: 0, stdout: "", stderr: "" }
        },
      })
      const pending = runContainer({ image: "kilo:local", name: "kilo-test" }, testHarness.runtime)
      testHarness.emit(signal)
      expect(cleaned).toEqual([])
      deferred.resolve(0)
      const result = await pending
      expect(result).toEqual({ code: 130, interrupted: true, cleanup: { status: "clean" } })
      expect(testHarness.killed).toEqual(["SIGTERM"])
      expect(cleaned).toEqual([["rm", "-f", "kilo-test"]])
      expect(testHarness.handlers.get("SIGINT")?.size ?? 0).toBe(0)
      expect(testHarness.handlers.get("SIGTERM")?.size ?? 0).toBe(0)
    }
  })

  test("reports cleanup failure and treats missing containers as clean", async () => {
    const deferred = Promise.withResolvers<number>()
    const failed = harness({
      exit: deferred.promise,
      async exec() {
        return { code: 1, stdout: "", stderr: "permission denied" }
      },
    })
    const pending = runContainer({ image: "kilo:local", name: "kilo-test" }, failed.runtime)
    failed.emit("SIGINT")
    deferred.resolve(143)
    const failedResult = await pending
    expect(failedResult.code).toBe(130)
    expect(failedResult.interrupted).toBe(true)
    expect(failedResult.cleanup).toEqual({ status: "failed", detail: "permission denied" })

    const deferredMissing = Promise.withResolvers<number>()
    const missing = harness({
      exit: deferredMissing.promise,
      async exec() {
        return { code: 1, stdout: "", stderr: "Error response from daemon: No such container: kilo-test" }
      },
    })
    const pendingMissing = runContainer({ image: "kilo:local", name: "kilo-test" }, missing.runtime)
    missing.emit("SIGTERM")
    deferredMissing.resolve(143)
    const missingResult = await pendingMissing
    expect(missingResult.cleanup).toEqual({ status: "clean" })

    const deferredRaced = Promise.withResolvers<number>()
    const raced = harness({
      exit: deferredRaced.promise,
      async exec() {
        return {
          code: 1,
          stdout: "",
          stderr: "Error response from daemon: removal of container kilo-test is already in progress",
        }
      },
    })
    const pendingRaced = runContainer({ image: "kilo:local", name: "kilo-test" }, raced.runtime)
    raced.emit("SIGINT")
    deferredRaced.resolve(143)
    const racedResult = await pendingRaced
    expect(racedResult.cleanup).toEqual({ status: "clean" })
  })

  test("treats cleanup execution errors as failed cleanup", async () => {
    const deferred = Promise.withResolvers<number>()
    const testHarness = harness({
      exit: deferred.promise,
      async exec() {
        throw new Error("docker rm unavailable")
      },
    })
    const pending = runContainer({ image: "kilo:local", name: "kilo-test" }, testHarness.runtime)
    testHarness.emit("SIGINT")
    deferred.resolve(143)
    const result = await pending
    expect(result.code).toBe(130)
    expect(result.cleanup).toEqual({ status: "failed", detail: "docker rm unavailable" })
  })

  test("skips named cleanup when no container name is available", async () => {
    const deferred = Promise.withResolvers<number>()
    const cleaned: string[][] = []
    const testHarness = harness({
      exit: deferred.promise,
      async exec(args) {
        cleaned.push(args)
        return { code: 0, stdout: "", stderr: "" }
      },
    })
    const pending = runContainer({ image: "kilo:local" }, testHarness.runtime)
    testHarness.emit("SIGINT")
    deferred.resolve(143)
    const result = await pending
    expect(result.code).toBe(130)
    expect(result.cleanup).toEqual({ status: "skipped", detail: "No container name was provided for cleanup" })
    expect(cleaned).toEqual([])
  })

  test("rejects invalid plans and spawn failures", async () => {
    const invalid = harness()
    const planError = await failure(runContainer({ image: "" }, invalid.runtime))
    if (!(planError instanceof DockerError)) throw new Error("expected DockerError")
    expect(planError.code).toBe("plan")
    expect(invalid.spawned).toEqual([])

    const unavailable = harness({ spawnError: new Error("spawn docker ENOENT") })
    const spawnError = await failure(runContainer({ image: "kilo:local" }, unavailable.runtime))
    if (!(spawnError instanceof DockerError)) throw new Error("expected DockerError")
    expect(spawnError.message).toMatch(/Failed to start docker/)
  })

  test("provides a Bun runtime with the Docker command interface", () => {
    const runtime = bunDockerRuntime()
    expect(typeof runtime.exec).toBe("function")
    expect(typeof runtime.spawn).toBe("function")
    expect(typeof runtime.signals.on).toBe("function")
    expect(typeof runtime.signals.off).toBe("function")
  })
})

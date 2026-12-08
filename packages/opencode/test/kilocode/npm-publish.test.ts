import { describe, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NpmPublish } from "../../script/kilocode/npm-publish"

const sha256 = "ab".repeat(32)

test("refuses an unsigned executable in an existing Darwin npm tarball", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kilo-darwin-npm-"))
  try {
    await mkdir(path.join(dir, "package/bin"), { recursive: true })
    await Bun.write(path.join(dir, "package/package.json"), JSON.stringify({ name: "kilo-fixture", version: "1.2.3" }))
    const signed = path.join(dir, "kilo")
    const packed = path.join(dir, "package/bin/kilo")
    const tarball = path.join(dir, "package.tgz")
    await Bun.write(signed, "fully signed macOS binary")
    await Bun.write(packed, "fully signed macOS binary")
    // Relative paths: Windows tar treats a drive letter in -C as a remote host.
    await $`tar -czf package.tgz package`.cwd(dir)
    await NpmPublish.verifyExecutable(tarball, signed, "@kilocode/cli-darwin-x64@1.2.3")
    await Bun.write(packed, "unsigned macOS binary")
    await $`tar -czf package.tgz package`.cwd(dir)
    await expect(NpmPublish.verifyExecutable(tarball, signed, "@kilocode/cli-darwin-x64@1.2.3")).rejects.toThrow(
      "does not match the signed build",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("refuses a tarball whose final executable member overwrites the signed bytes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kilo-darwin-npm-"))
  try {
    await mkdir(path.join(dir, "package/bin"), { recursive: true })
    await Bun.write(path.join(dir, "package/package.json"), JSON.stringify({ name: "kilo-fixture", version: "1.2.3" }))
    const signed = path.join(dir, "kilo")
    const packed = path.join(dir, "package/bin/kilo")
    const tar = path.join(dir, "package.tar")
    const archive = path.join(dir, "package.tgz")
    await Bun.write(signed, "fully signed macOS binary")
    await Bun.write(packed, "fully signed macOS binary")
    await $`tar -cf package.tar package`.cwd(dir)
    await Bun.write(packed, "")
    await $`tar -rf package.tar package/bin/kilo`.cwd(dir)
    await Bun.write(archive, Bun.gzipSync(await Bun.file(tar).bytes()))
    await expect(NpmPublish.verifyExecutable(archive, signed, "@kilocode/cli-darwin-x64@1.2.3")).rejects.toThrow(
      "does not match the signed build",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

describe("npm publish retry", () => {
  test("returns after the first successful attempt", async () => {
    const calls = { run: 0, exists: 0, sleep: 0 }

    await NpmPublish.retry({
      name: "@kilocode/test",
      version: "1.0.0",
      run: async () => {
        calls.run++
      },
      sha256,
      registryDigest: async () => {
        calls.exists++
        return undefined
      },
      sleep: async () => {
        calls.sleep++
      },
    })

    expect(calls).toEqual({ run: 1, exists: 0, sleep: 0 })
  })

  test("accepts the staged tarball that landed after a failed command", async () => {
    const calls = { run: 0, exists: 0, sleep: 0 }
    const err = new Error("connection closed")

    await NpmPublish.retry({
      name: "@kilocode/test",
      version: "1.0.0",
      run: async () => {
        calls.run++
        throw err
      },
      sha256,
      registryDigest: async () => {
        calls.exists++
        return sha256
      },
      sleep: async () => {
        calls.sleep++
      },
    })

    expect(calls).toEqual({ run: 1, exists: 1, sleep: 0 })
  })

  test("refuses a conflicting registry tarball for the same version", async () => {
    const err = new Error("version already exists")
    const delays: number[] = []
    await expect(
      NpmPublish.retry({
        name: "@kilocode/cli-darwin-arm64",
        version: "1.0.0",
        sha256,
        run: async () => {
          throw err
        },
        registryDigest: async () => "cd".repeat(32),
        sleep: async (ms) => {
          delays.push(ms)
        },
      }),
    ).rejects.toThrow("differs from the staged tarball")
    expect(delays).toEqual([])
  })

  test("retries an unpublished version after a delay", async () => {
    const calls = { run: 0, exists: 0 }
    const delays: number[] = []
    const err = new Error("registry unavailable")

    await NpmPublish.retry({
      name: "@kilocode/test",
      version: "1.0.0",
      run: async () => {
        calls.run++
        if (calls.run === 1) throw err
      },
      sha256,
      registryDigest: async () => {
        calls.exists++
        return undefined
      },
      sleep: async (ms) => {
        delays.push(ms)
      },
    })

    expect(calls).toEqual({ run: 2, exists: 1 })
    expect(delays).toHaveLength(1)
    expect(delays[0]).toBeGreaterThanOrEqual(10_000)
    expect(delays[0]).toBeLessThan(15_000)
  })

  test("accepts a version that becomes visible after a retry", async () => {
    const calls = { run: 0, exists: 0 }
    const delays: number[] = []
    const err = new Error("registry response lost")

    await NpmPublish.retry({
      name: "@kilocode/test",
      version: "1.0.0",
      run: async () => {
        calls.run++
        throw err
      },
      sha256,
      registryDigest: async () => {
        calls.exists++
        return calls.exists === 2 ? sha256 : undefined
      },
      sleep: async (ms) => {
        delays.push(ms)
      },
    })

    expect(calls).toEqual({ run: 2, exists: 2 })
    expect(delays).toHaveLength(1)
  })

  test("preserves the error after all attempts fail", async () => {
    const calls = { run: 0, exists: 0 }
    const delays: number[] = []
    const err = new Error("permission denied")

    const failure = await NpmPublish.retry({
      name: "@kilocode/test",
      version: "1.0.0",
      run: async () => {
        calls.run++
        throw err
      },
      sha256,
      registryDigest: async () => {
        calls.exists++
        return undefined
      },
      sleep: async (ms) => {
        delays.push(ms)
      },
    }).then(
      () => undefined,
      (error) => error,
    )

    expect(failure).toBe(err)
    expect(calls).toEqual({ run: 3, exists: 3 })
    expect(delays).toHaveLength(2)
    expect(delays[0]).toBeGreaterThanOrEqual(10_000)
    expect(delays[0]).toBeLessThan(15_000)
    expect(delays[1]).toBeGreaterThanOrEqual(20_000)
    expect(delays[1]).toBeLessThan(25_000)
  })
})

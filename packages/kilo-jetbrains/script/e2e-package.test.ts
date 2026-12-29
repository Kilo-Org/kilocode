import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  E2E_PACKAGE_SCHEMA,
  hostTarget,
  sha256File,
  sha256Path,
  validateE2EPackage,
  verifyE2EPackage,
  type E2EPackageManifest,
} from "./e2e-package-lib"

function digest(text: string) {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex")
}

function manifest(overrides: Partial<E2EPackageManifest> = {}): E2EPackageManifest {
  const host = hostTarget()
  const modules = {
    "lib/kilo.jetbrains-7.2.1.jar": digest("root"),
    "lib/modules/kilo.jetbrains.frontend.jar": digest("frontend"),
    "lib/modules/kilo.jetbrains.backend.jar": digest("backend"),
  }
  const pluginSha = digest("plugin")
  const cliSha = digest("cli")
  const classpath = [{ path: "/tmp/driver.jar", sha256: digest("driver") }]
  return {
    schemaVersion: E2E_PACKAGE_SCHEMA,
    target: host.target,
    platform: host.platform,
    ideVersion: "2026.1",
    plugin: { file: "kilo.jetbrains-7.2.1.zip", version: "7.2.1", sha256: pluginSha, modules },
    cli: { file: "kilo-cli.zip", sha256: cliSha },
    driver: { mainClass: "ai.kilocode.e2e.DriverMain", classpath },
    hashes: {
      pluginZip: pluginSha,
      cliDistribution: cliSha,
      pluginModules: modules,
      driverClasspath: { "/tmp/driver.jar": digest("driver") },
    },
    ...overrides,
  }
}

function writePackage(dir: string, value: E2EPackageManifest) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, value.plugin.file), "plugin")
  writeFileSync(join(dir, value.cli.file), "cli")
  writeFileSync(join(dir, "driver.jar"), "driver")
  const adjusted = {
    ...value,
    driver: {
      ...value.driver,
      classpath: value.driver.classpath.map((entry) => ({ ...entry, path: join(dir, "driver.jar") })),
    },
    hashes: {
      ...value.hashes,
      driverClasspath: Object.fromEntries(
        value.driver.classpath.map((entry) => [join(dir, "driver.jar"), entry.sha256]),
      ),
    },
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(adjusted))
  return adjusted
}

test("validates both split-mode sides and consistent hashes in the e2e manifest", () => {
  const value = manifest()
  expect(validateE2EPackage(JSON.parse(JSON.stringify(value)))).toEqual(value)
  const { ["lib/modules/kilo.jetbrains.backend.jar"]: _, ...missingBackend } = value.plugin.modules
  expect(() =>
    validateE2EPackage({
      ...value,
      plugin: { ...value.plugin, modules: missingBackend },
      hashes: { ...value.hashes, pluginModules: missingBackend },
    }),
  ).toThrow("split-mode side")
  expect(() => validateE2EPackage({ ...value, hashes: { ...value.hashes, pluginZip: "0".repeat(64) } })).toThrow(
    "plugin hashes disagree",
  )
  expect(() => validateE2EPackage({ ...value, schemaVersion: 2 })).toThrow("schemaVersion")
})

test("rejects wrong target, corrupt artifacts and mismatched classpath before execution", async () => {
  const root = mkdtempSync(join(tmpdir(), "kilo-e2e-package-"))
  try {
    const dir = join(root, "pkg")
    const value = writePackage(dir, manifest())
    const verified = await verifyE2EPackage(join(dir, "manifest.json"))
    expect(verified.plugin).toBe(join(dir, value.plugin.file))
    expect(verified.cli).toBe(join(dir, value.cli.file))
    expect(verified.classpath).toEqual([join(dir, "driver.jar")])
    await expect(verifyE2EPackage(join(dir, "manifest.json"), { host: { platform: "plan9", arch: "arm64" } })).rejects.toThrow(
      "does not match host",
    )
    writeFileSync(join(dir, value.plugin.file), "corrupt")
    await expect(verifyE2EPackage(join(dir, "manifest.json"))).rejects.toThrow("Plugin ZIP checksum mismatch")
    writeFileSync(join(dir, value.plugin.file), "plugin")
    writeFileSync(join(dir, value.cli.file), "corrupt")
    await expect(verifyE2EPackage(join(dir, "manifest.json"))).rejects.toThrow("CLI archive checksum mismatch")
    writeFileSync(join(dir, value.cli.file), "cli")
    writeFileSync(join(dir, "driver.jar"), "corrupt")
    await expect(verifyE2EPackage(join(dir, "manifest.json"))).rejects.toThrow("Driver classpath checksum mismatch")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("hashes files and directories deterministically", async () => {
  const root = mkdtempSync(join(tmpdir(), "kilo-e2e-hash-"))
  try {
    const dir = join(root, "classes")
    mkdirSync(join(dir, "a"), { recursive: true })
    writeFileSync(join(dir, "a", "x.txt"), "x")
    writeFileSync(join(dir, "b.txt"), "b")
    const first = await sha256Path(dir)
    const second = await sha256Path(dir)
    expect(first).toBe(second)
    expect(first).toBe(await sha256Path(dir))
    expect(await sha256File(join(dir, "b.txt"))).toBe(digest("b"))
    await expect(sha256Path(join(dir, "missing"))).rejects.toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

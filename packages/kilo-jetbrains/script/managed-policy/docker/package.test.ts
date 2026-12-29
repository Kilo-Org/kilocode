import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createLabPackage,
  LAB_MANIFEST,
  PackageError,
  packageFileNames,
  packageFilePath,
  platformForTarget,
  sha256File,
  sha256Text,
  targetForArch,
  targetForPlatform,
  validateLabPackage,
  verifyDriverClasspath,
  verifyEvidence,
  verifyInstalledPackage,
  verifyPackageArch,
  verifyPackageFiles,
  verifyPackageTarget,
  verifyPluginContent,
  type LabPackageManifest,
} from "./package"

const ROOT = "kilo.jetbrains/lib/kilo.jetbrains-7.2.1.jar"
const FRONTEND = "kilo.jetbrains/lib/modules/kilo.jetbrains.frontend.jar"
const BACKEND = "kilo.jetbrains/lib/modules/kilo.jetbrains.backend.jar"
const SHARED = "kilo.jetbrains/lib/modules/kilo.jetbrains.shared.jar"

function manifest(target: "linux-arm64" | "linux-x64" = "linux-arm64"): LabPackageManifest {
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
        { path: SHARED, sha256: sha256Text("shared") },
      ],
    },
  })
}

function writePackage(dir: string, value: LabPackageManifest = manifest()) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, value.plugin.file), "plugin")
  writeFileSync(join(dir, value.cli.file), "cli-archive")
  writeFileSync(join(dir, LAB_MANIFEST), JSON.stringify(value))
}

function pluginRoot(dir: string, entries: [string, string][]) {
  for (const [path, content] of entries) {
    const file = join(dir, path.replace(/^kilo\.jetbrains\//, ""))
    mkdirSync(join(file, ".."), { recursive: true })
    writeFileSync(file, content)
  }
  return dir
}

describe("lab package manifest", () => {
  test("maps targets and platforms for both supported architectures", () => {
    expect(targetForPlatform("linux/arm64")).toBe("linux-arm64")
    expect(targetForPlatform("linux/amd64")).toBe("linux-x64")
    expect(platformForTarget("linux-arm64")).toBe("linux/arm64")
    expect(platformForTarget("linux-x64")).toBe("linux/amd64")
    expect(targetForArch("arm64")).toEqual({ target: "linux-arm64", platform: "linux/arm64", arch: "arm64" })
    expect(targetForArch("x64")).toEqual({ target: "linux-x64", platform: "linux/amd64", arch: "x64" })
    expect(() => platformForTarget("darwin-arm64" as never)).toThrow(PackageError)
  })

  test("creates and validates a manifest with driver classpath hashes", () => {
    const value = manifest()
    expect(value.schemaVersion).toBe(1)
    expect(value.platform).toBe("linux/arm64")
    expect(value.hashes.pluginZip).toBe(value.plugin.sha256)
    expect(value.hashes.driverClasspath[FRONTEND]).toBe(sha256Text("frontend"))
    expect(validateLabPackage(JSON.parse(JSON.stringify(value)))).toEqual(value)
  })

  test("requires both split-mode sides and rejects malformed manifests", () => {
    const value = manifest()
    expect(() =>
      validateLabPackage({
        ...value,
        driver: { classpath: value.driver.classpath.filter((entry) => entry.path !== BACKEND) },
        hashes: {
          ...value.hashes,
          driverClasspath: Object.fromEntries(
            value.driver.classpath.filter((entry) => entry.path !== BACKEND).map((entry) => [entry.path, entry.sha256]),
          ),
        },
      }),
    ).toThrow("backend split-mode side")
    expect(() =>
      validateLabPackage({
        ...value,
        driver: { classpath: [{ ...value.driver.classpath[0]!, path: "/etc/passwd" }] },
      }),
    ).toThrow("escapes the plugin root")
    expect(() => validateLabPackage({ ...value, schemaVersion: 2 })).toThrow("schemaVersion")
    expect(() => validateLabPackage({ ...value, platform: "linux/arm64", target: "linux-x64" })).toThrow("does not match")
    expect(() => validateLabPackage({ ...value, plugin: { ...value.plugin, sha256: "nope" } })).toThrow("sha256")
    expect(() => validateLabPackage({ ...value, plugin: { ...value.plugin, file: "../x.zip" } })).toThrow("plain filename")
  })

  test("accepts build-metadata plugin versions and rejects unsafe filename versions", () => {
    const version = "7.0.1-rc.1+8d0c4147"
    const value = createLabPackage({
      target: "linux-arm64",
      plugin: { file: `kilo.jetbrains-${version}.zip`, version, sha256: sha256Text("plugin") },
      cli: {
        file: "kilo-7.11.3-linux-arm64.tar.gz",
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
    expect(validateLabPackage(JSON.parse(JSON.stringify(value)))).toEqual(value)
    expect(packageFileNames(version, "7.11.3", "linux-arm64")).toEqual({
      plugin: `kilo.jetbrains-${version}.zip`,
      cli: "kilo-7.11.3-linux-arm64.tar.gz",
    })
    expect(() => packageFileNames("../../escape", "7.11.3", "linux-arm64")).toThrow(PackageError)
    expect(() => packageFileNames(version, "bad/../cli", "linux-arm64")).toThrow(PackageError)
  })

  test("requires the root plugin jar and rejects mismatched driver classpath hashes", () => {
    const value = manifest()
    const withoutRoot = value.driver.classpath.filter((entry) => entry.path !== ROOT)
    expect(() =>
      validateLabPackage({
        ...value,
        driver: { classpath: withoutRoot },
        hashes: {
          ...value.hashes,
          driverClasspath: Object.fromEntries(withoutRoot.map((entry) => [entry.path, entry.sha256])),
        },
      }),
    ).toThrow("root plugin jar")
    expect(() => verifyDriverClasspath(value, value.driver.classpath)).not.toThrow()
    expect(() =>
      verifyDriverClasspath(value, value.driver.classpath.map((entry) =>
        entry.path === ROOT ? { ...entry, sha256: sha256Text("tampered") } : entry,
      )),
    ).toThrow("classpath hashes do not match")
  })

  test("validates package files, targets, and hashes before Docker", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-package-"))
    try {
      const value = manifest()
      writePackage(root, value)
      const files = await verifyPackageFiles(value, root)
      expect(await sha256File(files.plugin)).toBe(value.plugin.sha256)
      expect(await sha256File(files.cli)).toBe(value.cli.sha256)
      verifyPackageTarget(value, "linux/arm64")
      expect(() => verifyPackageTarget(value, "linux/amd64")).toThrow("does not match requested platform")
      verifyPackageArch(value, "arm64")
      expect(() => verifyPackageArch(value, "x64")).toThrow("host architecture")
      writeFileSync(join(root, value.plugin.file), "corrupt")
      await expect(verifyPackageFiles(value, root)).rejects.toThrow("Plugin ZIP checksum mismatch")
      expect(packageFilePath(root, value.cli.file)).toContain("kilo-7.11.3-linux-arm64.tar.gz")
      expect(() => packageFilePath(root, "../escape")).toThrow("escapes")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("lab installed content verification", () => {
  test("checks both split-mode sides and CLI binary against the supplied package", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-installed-"))
    try {
      const value = manifest()
      const plugins = join(root, "plugins")
      pluginRoot(plugins, [
        [ROOT, "root"],
        [FRONTEND, "frontend"],
        [BACKEND, "backend"],
        [SHARED, "shared"],
      ])
      const cli = join(root, "kilo")
      writeFileSync(cli, "cli-binary")
      const evidence = {
        pluginVersion: value.plugin.version,
        pluginZipSha: value.plugin.sha256,
        cliVersion: value.cli.version,
        platform: value.target,
        coreArchiveSha: value.cli.sha256,
        coreBinarySha: value.cli.binarySha256,
        driverClasspath: value.hashes.driverClasspath,
      }
      const marker = join(root, "kilo-plugin.sha256")
      writeFileSync(marker, `${value.plugin.sha256}\n`)
      const verified = await verifyInstalledPackage(value, {
        pluginRoot: plugins,
        cliBinary: cli,
        evidence,
        pluginMarker: marker,
      })
      expect(verified.driverClasspath).toEqual(value.hashes.driverClasspath)
      expect(verified.binarySha).toBe(value.cli.binarySha256)

      writeFileSync(join(plugins, "lib/modules/kilo.jetbrains.frontend.jar"), "tampered")
      await expect(
        verifyInstalledPackage(value, { pluginRoot: plugins, cliBinary: cli, evidence, pluginMarker: marker }),
      ).rejects.toThrow("does not match supplied artifact")
      writeFileSync(join(plugins, "lib/modules/kilo.jetbrains.frontend.jar"), "frontend")
      writeFileSync(cli, "other-binary")
      await expect(
        verifyInstalledPackage(value, { pluginRoot: plugins, cliBinary: cli, evidence, pluginMarker: marker }),
      ).rejects.toThrow("Installed CLI binary does not match")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("rejects stale evidence and install markers before UI actions", async () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-stale-"))
    try {
      const value = manifest()
      const plugins = pluginRoot(join(root, "plugins"), [
        [ROOT, "root"],
        [FRONTEND, "frontend"],
        [BACKEND, "backend"],
        [SHARED, "shared"],
      ])
      const cli = join(root, "kilo")
      writeFileSync(cli, "cli-binary")
      const evidence = {
        pluginVersion: value.plugin.version,
        pluginZipSha: value.plugin.sha256,
        cliVersion: value.cli.version,
        platform: value.target,
        coreArchiveSha: value.cli.sha256,
        coreBinarySha: value.cli.binarySha256,
        driverClasspath: value.hashes.driverClasspath,
      }
      expect(verifyEvidence(value, evidence)).toBe(evidence)
      expect(() => verifyEvidence(value, { ...evidence, pluginZipSha: "0".repeat(64) })).toThrow("Stale install evidence")
      expect(() => verifyEvidence(value, { ...evidence, driverClasspath: {} })).toThrow("driver classpath")
      expect(() => verifyEvidence(value, { ...evidence, platform: "linux-x64" })).toThrow("Stale install evidence")
      const marker = join(root, "kilo-plugin.sha256")
      writeFileSync(marker, `${"0".repeat(64)}\n`)
      await expect(
        verifyInstalledPackage(value, { pluginRoot: plugins, cliBinary: cli, evidence, pluginMarker: marker }),
      ).rejects.toThrow("plugin install marker")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("hash helpers match file content digests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kilo-hash-"))
    try {
      const file = join(dir, "x")
      writeFileSync(file, "hello")
      expect(await sha256File(file)).toBe(sha256Text("hello"))
      await expect(verifyPluginContent(manifest(), dir)).rejects.toThrow("Installed plugin is missing")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

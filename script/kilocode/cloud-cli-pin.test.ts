// kilocode_change - new file
import { describe, expect, test } from "bun:test"
import { bumpArtifact, bumpLock, bumpSdk, bumpVersion, pinAction } from "./cloud-cli-pin"

describe("bumpVersion", () => {
  test("rewrites the cloud-agent-next CLI pin", () => {
    expect(bumpVersion("export const KILO_CLI_VERSION = '7.8.17';\n", "7.9.3")).toBe(
      "export const KILO_CLI_VERSION = '7.9.3';\n",
    )
  })

  test("refuses a file without the pin", () => {
    expect(() => bumpVersion("export const VERSION = '7.8.17';\n", "7.9.3")).toThrow("KILO_CLI_VERSION")
  })
})

describe("bumpArtifact", () => {
  const text = `export const PINNED_CLIS = {
  kilo: {
    version: KILO_CLI_VERSION,
    sha256: 'dd4920830a587aaab8aec12f64afcff640538fba27c5eb645160e64ba5972217',
    executable: 'package/bin/kilo',
    reportedVersion: KILO_CLI_VERSION,
  },
  kilo2: {
    version: '0.0.0-v2-273',
    sha256: 'c8927019bd79831c8a0f70f0354f8260ee0242d7a2f14650e4f65680b5a665ed',
    executable: 'package/bin/kilo2',
    reportedVersion: 'kilo2 v0.0.0-v2-273',
  },
} as const
`

  test("rewrites only the kilo sha256", () => {
    const out = bumpArtifact(text, "a".repeat(64))
    expect(out).toContain(`sha256: '${"a".repeat(64)}'`)
    expect(out).toContain("sha256: 'c8927019bd79831c8a0f70f0354f8260ee0242d7a2f14650e4f65680b5a665ed'")
  })

  test("refuses a file without the kilo sha256", () => {
    expect(() => bumpArtifact("export const PINNED_CLIS = {}\n", "a".repeat(64))).toThrow("kilo sha256")
  })
})

describe("bumpSdk", () => {
  test("rewrites the @kilocode/sdk pin", () => {
    const text = `{\n  "devDependencies": {\n    "@kilocode/sdk": "7.8.17",\n    "@types/node": "24.0.0"\n  }\n}\n`
    expect(bumpSdk(text, "7.9.3")).toContain(`"@kilocode/sdk": "7.9.3"`)
    expect(bumpSdk(text, "7.9.3")).toContain(`"@types/node": "24.0.0"`)
  })

  test("refuses a manifest without the sdk pin", () => {
    expect(() => bumpSdk(`{"dependencies": {}}\n`, "7.9.3")).toThrow("@kilocode/sdk")
  })
})

describe("bumpLock", () => {
  const old = "7.8.17"
  const next = "7.9.3"
  const integrity = `sha512-${"b".repeat(86)}==`
  const text = `importers:
  services/cloud-agent-next:
    devDependencies:
      '@kilocode/sdk':
        specifier: 7.8.17
        version: 7.8.17
  services/cloud-agent-next/wrapper:
    dependencies:
      '@kilocode/sdk':
        specifier: 7.8.17
        version: 7.8.17
packages:
  '@kilocode/sdk@7.8.17':
    resolution: {integrity: sha512-${"a".repeat(86)}==}
snapshots:
  '@kilocode/sdk@7.8.17':
    dependencies:
      cross-spawn: 7.1.1
`

  test("rewrites the sdk importer, package and snapshot entries", () => {
    const out = bumpLock(text, old, next, integrity)
    expect(out).not.toContain(old)
    expect(out.match(new RegExp(`specifier: ${next}`, "g"))).toHaveLength(2)
    expect(out.match(new RegExp(`version: ${next}`, "g"))).toHaveLength(2)
    expect(out).toContain(`'@kilocode/sdk@${next}':\n    resolution: {integrity: ${integrity}}`)
    expect(out).toContain(`'@kilocode/sdk@${next}':\n    dependencies:`)
    expect(out).toContain("cross-spawn: 7.1.1")
  })

  test("keeps an unrelated dependency entry untouched", () => {
    const out = bumpLock(
      `${text}  '@kilocode/cli@7.8.17':\n    resolution: {integrity: sha512-${"c".repeat(86)}==}\n`,
      old,
      next,
      integrity,
    )
    expect(out).toContain(`'@kilocode/cli@7.8.17':`)
  })

  test("refuses a lockfile without the sdk entry", () => {
    expect(() => bumpLock("packages: {}\n", old, next, integrity)).toThrow("@kilocode/sdk@7.8.17")
  })
})

describe("pinAction", () => {
  test("bumps when cloud main pins an older CLI", () => {
    expect(pinAction("7.8.17", "7.9.3")).toBe("bump")
    expect(pinAction("7.9.3", "7.10.0")).toBe("bump")
  })

  test("is a no-op for the same CLI version", () => {
    expect(pinAction("7.9.3", "7.9.3")).toBe("same")
  })

  test("skips a re-run of an older release", () => {
    expect(pinAction("7.10.0", "7.9.3")).toBe("newer")
  })
})

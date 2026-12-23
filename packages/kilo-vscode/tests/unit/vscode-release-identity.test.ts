import { describe, expect, test } from "bun:test"
import {
  CLI_TARGETS,
  identityProblems,
  parseEvidence,
  parseSidecar,
  type IdentityInput,
} from "../../script/release-identity"

const VERSION = "7.11.3"
const VSIX = "a".repeat(64)
const SIDECAR = "b".repeat(64)
const CORE = "c".repeat(64)
const COMMIT = "d".repeat(40)
const TARGET = "win32-x64"

const rawEvidence = () => ({
  version: VERSION,
  product: "vscode",
  generated: "2026-12-23T00:00:00.000Z",
  expected: 8,
  entries: [
    {
      artifact: `kilo-vscode-${TARGET}.vsix`,
      sha256: VSIX,
      size: 1234,
      sbom: `kilo-vscode-${TARGET}.vsix.cdx.json`,
      sbomSha256: SIDECAR,
      target: TARGET,
    },
  ],
})

const rawSidecar = () => ({
  metadata: {
    component: {
      name: "kilo-code",
      version: VERSION,
      hashes: [{ alg: "SHA-256", content: VSIX }],
    },
    properties: [
      { name: "kilocode:subject:name", value: `kilo-vscode-${TARGET}.vsix` },
      { name: "kilocode:subject:sha256", value: VSIX },
      { name: "kilocode:subject:size", value: "1234" },
      { name: "kilocode:target:platform", value: TARGET },
      { name: "kilocode:embedded:cli", value: "windows-x64" },
      { name: "kilocode:release:version", value: VERSION },
      { name: "kilocode:release:channel", value: "latest" },
      { name: "kilocode:build:commit", value: COMMIT },
      { name: "kilocode:build:run", value: "123456" },
      { name: "kilocode:build:workflow", value: "publish" },
    ],
  },
})

function input(): IdentityInput {
  const evidence = parseEvidence(rawEvidence())
  const entry = evidence.entries[0]
  if (!entry) throw new Error("missing test entry")
  return {
    target: TARGET,
    version: VERSION,
    sourceCommit: COMMIT,
    channel: "latest",
    sidecarFile: `kilo-vscode-${TARGET}.vsix.cdx.json`,
    archive: {
      file: `/tmp/kilo-vscode-${TARGET}.vsix`,
      entry: "extension/bin/kilo.exe",
      version: VERSION,
      vsixSha256: VSIX,
      coreSha256: CORE,
      size: 1234,
    },
    evidence,
    entry,
    sidecar: parseSidecar(rawSidecar()),
    sidecarSha256: SIDECAR,
    coreArchiveSha256: CORE,
  }
}

function problems(mutate: (value: IdentityInput) => void) {
  const value = input()
  mutate(value)
  return identityProblems(value)
}

describe("VS Code release identity parsing", () => {
  test("parses the evidence manifest and sidecar properties", () => {
    const evidence = parseEvidence(rawEvidence())
    expect(evidence.product).toBe("vscode")
    expect(evidence.entries[0]).toEqual({
      artifact: `kilo-vscode-${TARGET}.vsix`,
      sha256: VSIX,
      size: 1234,
      sbom: `kilo-vscode-${TARGET}.vsix.cdx.json`,
      sbomSha256: SIDECAR,
      target: TARGET,
    })
    const sidecar = parseSidecar(rawSidecar())
    expect(sidecar).toMatchObject({
      name: "kilo-code",
      version: VERSION,
      sha256: VSIX,
      size: 1234,
      target: TARGET,
      embedded: "windows-x64",
      releaseVersion: VERSION,
      releaseChannel: "latest",
      buildCommit: COMMIT,
      buildRun: "123456",
      buildWorkflow: "publish",
      subjectName: `kilo-vscode-${TARGET}.vsix`,
      subjectSha256: VSIX,
    })
    expect(CLI_TARGETS[TARGET]).toBe("windows-x64")
    expect(CLI_TARGETS["darwin-arm64"]).toBe("darwin-arm64")
  })

  test("rejects malformed evidence and sidecars", () => {
    expect(() => parseEvidence({ ...rawEvidence(), product: "cli" })).toThrow('must be "vscode"')
    expect(() => parseEvidence({ ...rawEvidence(), entries: [{}] })).toThrow("artifact")
    const missing = rawSidecar()
    missing.metadata.properties = missing.metadata.properties.filter(
      (item) => item.name !== "kilocode:build:commit",
    )
    expect(() => parseSidecar(missing)).toThrow("sidecar must declare kilocode:build:commit")
  })
})

describe("VS Code release identity verification", () => {
  test("accepts a matching packaged artifact identity", () => {
    expect(identityProblems(input())).toEqual([])
  })

  test("reports version, target, sidecar and digest mismatches", () => {
    expect(problems((value) => (value.evidence.version = "7.11.2"))).toContain(
      "evidence version 7.11.2 does not match release 7.11.3",
    )
    expect(problems((value) => (value.entry.sha256 = "e".repeat(64)))).toContain(
      `VSIX SHA-256 ${VSIX} does not match evidence ${"e".repeat(64)}`,
    )
    expect(problems((value) => (value.sidecarSha256 = "e".repeat(64)))).toContain(
      `sidecar SHA-256 ${"e".repeat(64)} does not match evidence ${SIDECAR}`,
    )
    expect(problems((value) => (value.sidecar.embedded = "linux-x64"))).toContain(
      'sidecar embedded CLI "linux-x64" does not match windows-x64',
    )
    expect(problems((value) => (value.archive.version = "7.11.2"))).toContain(
      "VSIX extension version 7.11.2 does not match release 7.11.3",
    )
    expect(problems((value) => (value.sidecar.sha256 = "e".repeat(64)))).toContain(
      `sidecar subject hash ${"e".repeat(64)} does not match VSIX SHA-256 ${VSIX}`,
    )
  })

  test("reports provenance, source revision and Core archive mismatches", () => {
    expect(problems((value) => (value.sourceCommit = "f".repeat(40)))).toContain(
      `sidecar build commit ${COMMIT} does not match expected source ${"f".repeat(40)}`,
    )
    expect(problems((value) => (value.sidecar.buildCommit = "short"))).toContain(
      'sidecar build commit "short" is not a full 40-hex commit',
    )
    expect(problems((value) => (value.sidecar.buildRun = "abc"))).toContain(
      'sidecar build run "abc" is not a numeric run id',
    )
    expect(problems((value) => (value.sidecar.buildWorkflow = "ci"))).toContain(
      'sidecar build workflow "ci" is not "publish"',
    )
    expect(problems((value) => (value.channel = "rc"))).toContain(
      "sidecar release channel latest does not match rc",
    )
    expect(problems((value) => (value.coreArchiveSha256 = "e".repeat(64)))).toContain(
      `embedded Core SHA-256 ${CORE} does not match released CLI archive ${"e".repeat(64)}`,
    )
    expect(problems((value) => (value.entry.error = "missing license"))).toContain(
      "evidence entry reports an error: missing license",
    )
  })

  test("reports missing evidence fields and sidecar file mismatch", () => {
    expect(problems((value) => delete value.entry.sha256)).toContain(
      "evidence entry must record a lowercase hex SHA-256 for the VSIX",
    )
    expect(problems((value) => (value.entry.sbom = "other.cdx.json"))).toContain(
      'evidence sidecar "other.cdx.json" does not match kilo-vscode-win32-x64.vsix.cdx.json',
    )
    expect(problems((value) => (value.sidecarFile = "other.cdx.json"))).toContain(
      "sidecar file other.cdx.json does not match kilo-vscode-win32-x64.vsix.cdx.json",
    )
    expect(problems((value) => (value.sidecar.subjectName = "other.vsix"))).toContain(
      'sidecar subject name "other.vsix" does not match kilo-vscode-win32-x64.vsix',
    )
  })
})

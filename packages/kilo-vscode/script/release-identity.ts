import { basename } from "node:path"

const SHA256 = /^[0-9a-f]{64}$/
const COMMIT = /^[0-9a-f]{40}$/
const RUN = /^\d+$/

export const CLI_TARGETS: Record<string, string> = {
  "linux-x64": "linux-x64",
  "linux-arm64": "linux-arm64",
  "alpine-x64": "linux-x64-musl",
  "alpine-arm64": "linux-arm64-musl",
  "darwin-x64": "darwin-x64",
  "darwin-arm64": "darwin-arm64",
  "win32-x64": "windows-x64",
  "win32-arm64": "windows-arm64",
}

export type EvidenceEntry = {
  artifact: string
  sha256?: string
  size?: number
  sbom?: string
  sbomSha256?: string
  target?: string
  error?: string
}

export type Evidence = {
  version: string
  product: string
  generated: string
  expected: number
  entries: EvidenceEntry[]
}

export type Sidecar = {
  name: string
  version: string
  sha256: string
  size?: number
  target: string
  embedded: string
  releaseVersion: string
  releaseChannel: string
  buildCommit: string
  buildRun: string
  buildWorkflow: string
  subjectName: string
  subjectSha256: string
  subjectSize?: number
}

export type Artifact = {
  file: string
  entry: string
  version: string
  vsixSha256: string
  coreSha256: string
  size?: number
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value == null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} must be a non-empty string`)
  return value
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  return string(value, label)
}

function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number`)
  }
  return value
}

export function parseEvidence(input: unknown): Evidence {
  const root = object(input, "VS Code evidence manifest")
  const product = string(root.product, "evidence product")
  if (product !== "vscode") throw new Error(`evidence product must be "vscode", got ${JSON.stringify(product)}`)
  if (!Array.isArray(root.entries)) throw new Error("evidence entries must be an array")
  const entries = root.entries.map((item, index) => {
    const entry = object(item, `evidence entries[${index}]`)
    return {
      artifact: string(entry.artifact, `evidence entries[${index}].artifact`),
      sha256: optionalString(entry.sha256, `evidence entries[${index}].sha256`),
      size: optionalNumber(entry.size, `evidence entries[${index}].size`),
      sbom: optionalString(entry.sbom, `evidence entries[${index}].sbom`),
      sbomSha256: optionalString(entry.sbomSha256, `evidence entries[${index}].sbomSha256`),
      target: optionalString(entry.target, `evidence entries[${index}].target`),
      error: optionalString(entry.error, `evidence entries[${index}].error`),
    }
  })
  return {
    version: string(root.version, "evidence version"),
    product,
    generated: string(root.generated, "evidence generated"),
    expected: optionalNumber(root.expected, "evidence expected") ?? 0,
    entries,
  }
}

function properties(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) return new Map()
  const map = new Map<string, string>()
  for (const raw of value) {
    if (typeof raw !== "object" || raw == null) continue
    const item = raw as { name?: unknown; value?: unknown }
    if (typeof item.name !== "string" || typeof item.value !== "string") continue
    map.set(item.name, item.value)
  }
  return map
}

export function parseSidecar(input: unknown): Sidecar {
  const root = object(input, "VSIX sidecar")
  const meta = object(root.metadata, "sidecar metadata")
  const subject = object(meta.component, "sidecar metadata.component")
  const props = properties(meta.properties)
  const get = (name: string) => {
    const value = props.get(`kilocode:${name}`)
    if (!value) throw new Error(`sidecar must declare kilocode:${name}`)
    return value
  }
  const hashes = Array.isArray(subject.hashes) ? subject.hashes : []
  const hash = hashes.find(
    (item) =>
      typeof item === "object" && item != null && (item as { alg?: unknown }).alg === "SHA-256",
  ) as { content?: unknown } | undefined
  const sha = string(hash?.content, "sidecar metadata.component SHA-256 hash")
  const size = props.get("kilocode:subject:size")
  const subjectSize = size === undefined ? undefined : Number(size)
  if (subjectSize !== undefined && !Number.isFinite(subjectSize)) {
    throw new Error("sidecar kilocode:subject:size must be a number")
  }
  return {
    name: string(subject.name, "sidecar metadata.component.name"),
    version: string(subject.version, "sidecar metadata.component.version"),
    sha256: sha,
    size: subjectSize,
    target: get("target:platform"),
    embedded: get("embedded:cli"),
    releaseVersion: get("release:version"),
    releaseChannel: get("release:channel"),
    buildCommit: get("build:commit"),
    buildRun: get("build:run"),
    buildWorkflow: get("build:workflow"),
    subjectName: get("subject:name"),
    subjectSha256: get("subject:sha256"),
    subjectSize,
  }
}

export type IdentityInput = {
  target: string
  version: string
  sourceCommit?: string
  channel?: string
  sidecarFile?: string
  archive: Artifact
  evidence: Evidence
  entry: EvidenceEntry
  sidecar: Sidecar
  sidecarSha256: string
  coreArchiveSha256?: string
}

/** Every reason the packaged artifact does not match its published/built release identity. */
export function identityProblems(input: IdentityInput): string[] {
  const problems: string[] = []
  const expectedArtifact = `kilo-vscode-${input.target}.vsix`
  const expectedSidecar = `${expectedArtifact}.cdx.json`
  const expectedCli = CLI_TARGETS[input.target]

  if (!expectedCli) problems.push(`unsupported VS Code target ${JSON.stringify(input.target)}`)
  if (input.evidence.version !== input.version) {
    problems.push(`evidence version ${input.evidence.version} does not match release ${input.version}`)
  }
  if (input.entry.artifact !== expectedArtifact) {
    problems.push(`evidence entry artifact ${input.entry.artifact} does not match ${expectedArtifact}`)
  }
  if (input.entry.target !== input.target) {
    problems.push(`evidence entry target ${JSON.stringify(input.entry.target)} does not match ${input.target}`)
  }
  if (!input.entry.sha256 || !SHA256.test(input.entry.sha256)) {
    problems.push("evidence entry must record a lowercase hex SHA-256 for the VSIX")
  } else if (input.entry.sha256 !== input.archive.vsixSha256) {
    problems.push(
      `VSIX SHA-256 ${input.archive.vsixSha256} does not match evidence ${input.entry.sha256}`,
    )
  }
  if (input.entry.size === undefined) {
    problems.push("evidence entry must record the VSIX size")
  } else if (input.archive.size !== undefined && input.entry.size !== input.archive.size) {
    problems.push(`VSIX size ${input.archive.size} does not match evidence ${input.entry.size}`)
  }
  if (input.entry.sbom !== expectedSidecar) {
    problems.push(`evidence sidecar ${JSON.stringify(input.entry.sbom)} does not match ${expectedSidecar}`)
  }
  if (input.sidecarFile && basename(input.sidecarFile) !== expectedSidecar) {
    problems.push(`sidecar file ${basename(input.sidecarFile)} does not match ${expectedSidecar}`)
  }
  if (!input.entry.sbomSha256 || !SHA256.test(input.entry.sbomSha256)) {
    problems.push("evidence entry must record a lowercase hex SHA-256 for the sidecar")
  } else if (input.entry.sbomSha256 !== input.sidecarSha256) {
    problems.push(
      `sidecar SHA-256 ${input.sidecarSha256} does not match evidence ${input.entry.sbomSha256}`,
    )
  }

  if (input.sidecar.name !== "kilo-code") {
    problems.push(`sidecar names extension ${JSON.stringify(input.sidecar.name)}, expected "kilo-code"`)
  }
  if (input.sidecar.version !== input.version) {
    problems.push(`sidecar version ${input.sidecar.version} does not match release ${input.version}`)
  }
  if (input.sidecar.releaseVersion !== input.version) {
    problems.push(`sidecar release version ${input.sidecar.releaseVersion} does not match release ${input.version}`)
  }
  if (input.sidecar.target !== input.target) {
    problems.push(`sidecar target ${JSON.stringify(input.sidecar.target)} does not match ${input.target}`)
  }
  if (expectedCli && input.sidecar.embedded !== expectedCli) {
    problems.push(`sidecar embedded CLI ${JSON.stringify(input.sidecar.embedded)} does not match ${expectedCli}`)
  }
  if (input.sidecar.sha256 !== input.archive.vsixSha256) {
    problems.push(
      `sidecar subject hash ${input.sidecar.sha256} does not match VSIX SHA-256 ${input.archive.vsixSha256}`,
    )
  }
  if (input.sidecar.subjectName !== expectedArtifact) {
    problems.push(`sidecar subject name ${JSON.stringify(input.sidecar.subjectName)} does not match ${expectedArtifact}`)
  }
  if (input.sidecar.subjectSha256 !== input.archive.vsixSha256) {
    problems.push(
      `sidecar kilocode:subject:sha256 ${input.sidecar.subjectSha256} does not match VSIX SHA-256 ${input.archive.vsixSha256}`,
    )
  }
  if (input.archive.size !== undefined && input.sidecar.size !== undefined && input.sidecar.size !== input.archive.size) {
    problems.push(`sidecar size ${input.sidecar.size} does not match VSIX size ${input.archive.size}`)
  }
  if (!COMMIT.test(input.sidecar.buildCommit)) {
    problems.push(`sidecar build commit ${JSON.stringify(input.sidecar.buildCommit)} is not a full 40-hex commit`)
  }
  if (input.sourceCommit !== undefined && input.sidecar.buildCommit !== input.sourceCommit) {
    problems.push(`sidecar build commit ${input.sidecar.buildCommit} does not match expected source ${input.sourceCommit}`)
  }
  if (!RUN.test(input.sidecar.buildRun)) {
    problems.push(`sidecar build run ${JSON.stringify(input.sidecar.buildRun)} is not a numeric run id`)
  }
  if (input.sidecar.buildWorkflow !== "publish") {
    problems.push(`sidecar build workflow ${JSON.stringify(input.sidecar.buildWorkflow)} is not "publish"`)
  }
  if (input.channel !== undefined && input.sidecar.releaseChannel !== input.channel) {
    problems.push(`sidecar release channel ${input.sidecar.releaseChannel} does not match ${input.channel}`)
  }
  if (input.archive.version !== input.version) {
    problems.push(`VSIX extension version ${input.archive.version} does not match release ${input.version}`)
  }
  if (input.coreArchiveSha256 !== undefined && input.coreArchiveSha256 !== input.archive.coreSha256) {
    problems.push(
      `embedded Core SHA-256 ${input.archive.coreSha256} does not match released CLI archive ${input.coreArchiveSha256}`,
    )
  }
  if (input.entry.error) {
    problems.push(`evidence entry reports an error: ${input.entry.error}`)
  }
  return problems
}

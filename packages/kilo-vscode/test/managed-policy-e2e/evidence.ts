import { createHash } from "node:crypto"
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs"
import { basename, join, relative, resolve } from "node:path"
import type { ManagedPolicyReport } from "@kilocode/kilo-e2e/managed-policy/report"
import { SetupError } from "./errors"
import type { CaseResult } from "./report"

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function sha256File(path: string): string {
  return sha256(readFileSync(path))
}

function lexicalPath(artifactsDir: string, name: string): string | undefined {
  if (!name || name.includes("\0")) return undefined
  if (name.startsWith("/") || name.includes("\\")) return undefined
  if (name.split("/").some((part) => part === "..")) return undefined
  const root = resolve(artifactsDir)
  const file = resolve(root, name)
  const rel = relative(root, file)
  if (!rel || rel.startsWith("..")) return undefined
  return file
}

function regularFile(path: string): boolean {
  try {
    const info = lstatSync(path)
    return info.isFile() && !info.isSymbolicLink()
  } catch {
    return false
  }
}

export function screenshotPath(artifactsDir: string, name: string): string | undefined {
  const file = lexicalPath(artifactsDir, name)
  if (!file || !existsSync(file)) return file
  if (!regularFile(file)) return undefined
  try {
    const root = realpathSync(resolve(artifactsDir))
    const real = realpathSync(file)
    const rel = relative(root, real)
    if (!rel || rel.startsWith("..")) return undefined
    return file
  } catch {
    return undefined
  }
}

export function isPng(path: string): boolean {
  if (!regularFile(path)) return false
  try {
    if (statSync(path).size < PNG.length) return false
    const fd = openSync(path, "r")
    try {
      const header = Buffer.alloc(PNG.length)
      const read = readSync(fd, header, 0, PNG.length, 0)
      return read === PNG.length && PNG.every((value, index) => header[index] === value)
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

export function enforceCaseEvidence(results: CaseResult[], artifactsDir: string): CaseResult[] {
  return results.map((row) => {
    if (row.result !== "passed" && row.result !== "failed" && row.result !== "blocked") {
      return row
    }
    const existing = row.screenshots.filter((name) => {
      const file = screenshotPath(artifactsDir, name)
      return file !== undefined && isPng(file)
    })
    if (existing.length > 0) {
      return row.screenshots.length === existing.length ? row : { ...row, screenshots: existing }
    }
    if (row.result !== "passed") return { ...row, screenshots: [] }
    return {
      ...row,
      result: "failed",
      screenshots: [],
      error: `Missing screenshot evidence for ${row.id}`,
    }
  })
}

export function validateScreenshots(report: ManagedPolicyReport, artifactsDir: string): void {
  for (const row of report.cases) {
    if (row.status === "not_applicable" || row.status === "not_run") continue
    if (!row.screenshots.length) {
      throw new SetupError(`Report case ${row.id} (${row.status}) has no screenshot evidence`)
    }
    for (const name of row.screenshots) {
      const file = screenshotPath(artifactsDir, name)
      if (!file || !isPng(file)) {
        throw new SetupError(`Report case ${row.id} references missing or invalid screenshot evidence: ${name}`)
      }
    }
  }
  for (const name of report.artifacts.screenshots) {
    const file = screenshotPath(artifactsDir, name)
    if (!file || !isPng(file)) {
      throw new SetupError(`Report references missing or invalid screenshot artifact: ${name}`)
    }
  }
  for (const name of report.artifacts.logs) {
    const file = screenshotPath(artifactsDir, name)
    if (!file || !regularFile(file)) {
      throw new SetupError(`Report references missing log artifact: ${name}`)
    }
  }
  const vsix = report.artifacts.vsix
  if (!vsix) throw new SetupError("Report is missing the VSIX artifact reference")
  const file = screenshotPath(artifactsDir, vsix)
  if (!file || !regularFile(file)) {
    throw new SetupError(`Report references missing or invalid VSIX artifact: ${vsix}`)
  }
  const digest = sha256File(file)
  if (digest !== report.provenance.digests.vsix) {
    throw new SetupError(
      `VSIX digest ${digest} does not match report provenance digest ${report.provenance.digests.vsix}`,
    )
  }
}

export function validateArtifactsDir(path: string): string {
  const root = resolve(path)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new SetupError(`Artifact directory does not exist: ${path}`)
  }
  return root
}

export function declaredScreenshots(artifactsDir: string): string[] {
  if (!existsSync(artifactsDir)) return []
  return readdirSync(artifactsDir)
    .filter((name) => basename(name).endsWith(".png"))
    .filter((name) => isPng(join(artifactsDir, name)))
    .sort()
}

export function verifyReportEvidence(report: ManagedPolicyReport, artifactsDir: string): void {
  validateArtifactsDir(artifactsDir)
  if (report.counts.total === 0) throw new SetupError("Report contains no executed cases")
  validateScreenshots(report, artifactsDir)
  const reportFile = existsSync(join(artifactsDir, "report.json"))
  if (!reportFile) throw new SetupError(`Report file is missing from ${artifactsDir}`)
}

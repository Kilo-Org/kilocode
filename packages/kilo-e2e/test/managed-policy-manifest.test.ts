import { describe, expect, test } from "bun:test"
import {
  assertManagedPolicyBaseline,
  assertManagedPolicyManifestFresh,
  assertManagedPolicySource,
  buildManagedPolicyManifest,
  checkManagedPolicyManifest,
  manifestContentDigest,
  managedPolicyJsonSchema,
  ManifestError,
  validateManagedPolicyManifest,
  type ManagedPolicyManifest,
} from "../src/managed-policy/manifest"
import { V1_SOURCE } from "../src/managed-policy/revision"
import { listManagedPolicyScenarios, ZSH_SCENARIO_SELECTORS } from "../src/managed-policy/scenarios"

async function readJson(path: string): Promise<unknown> {
  return Bun.file(new URL(path, import.meta.url)).json()
}

async function fixtureFiles() {
  const manifest = await readJson("../manifest/managed-policy.v1.json")
  const baseline = await readJson("../manifest/managed-policy-baseline.v1.json")
  const schema = await readJson("../schema/managed-policy-manifest.v1.json")
  return { manifest, baseline, schema }
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function manifestError(run: () => unknown): ManifestError {
  try {
    run()
  } catch (error) {
    if (error instanceof ManifestError) return error
    throw error
  }
  throw new Error("expected a ManifestError")
}

describe("portable managed policy manifest", () => {
  test("matches the recorded v1 baseline snapshot for all 106 Bash and 11 zsh entries", async () => {
    const manifest = buildManagedPolicyManifest()
    const baseline = (await readJson("../manifest/managed-policy-baseline.v1.json")) as ManagedPolicyManifest
    expect(manifest).toEqual(baseline)
    expect(manifest.cases).toHaveLength(106)
    expect(manifest.matrix).toEqual({ bash: 106, zsh: 11 })
    expect(manifest.zsh.ids).toHaveLength(11)
    expect(manifest.history).toHaveLength(3)
    expect(manifest.source.recordedRevision).toBe(V1_SOURCE.recordedRevision)
    expect(manifest.source.baselineRevision).toBe(V1_SOURCE.baselineRevision)
    expect(new Set(manifest.cases.map((row) => row.id)).size).toBe(106)
    expect(manifest.zsh.ids).toEqual(listManagedPolicyScenarios(ZSH_SCENARIO_SELECTORS).map((row) => row.id))

    const customer = manifest.cases.filter((row) => row.group === "CUSTOMER")
    expect(customer.map((row) => row.id)).toEqual(["CUS-01-git-allow", "CUS-02-get-content-strictest-ask"])
    expect(customer[0]).toMatchObject({
      kind: "chat",
      expect: { kind: "success", attribution: "none", match: { source: "Finished CUS-01-git-allow\\." } },
    })
    expect(customer[1]).toMatchObject({
      kind: "chat",
      expect: {
        kind: "prompt",
        match: { source: "Your organization requires a one-time approval for this action\\." },
      },
    })
  })

  test("checked-in manifest, schema, and baseline are current", async () => {
    const files = await fixtureFiles()
    const issues = checkManagedPolicyManifest({
      manifest: files.manifest,
      baseline: files.baseline,
      schema: files.schema,
      current: buildManagedPolicyManifest(),
      expectedSchema: managedPolicyJsonSchema(),
    })
    expect(issues).toEqual([])
    const schema = managedPolicyJsonSchema()
    expect(String(schema.$schema)).toContain("2020-12")
    expect(files.schema).toEqual(schema)
  })

  test("rejects duplicates in cases and history", async () => {
    const manifest = buildManagedPolicyManifest()
    const duplicated = clone(manifest)
    duplicated.cases.push(clone(duplicated.cases[0]!))
    expect(manifestError(() => validateManagedPolicyManifest(duplicated)).code).toBe("duplicate")

    const historyDuplicate = clone(manifest)
    historyDuplicate.history.push(
      clone({ ...historyDuplicate.history[0]!, id: historyDuplicate.cases[0]!.id }),
    )
    expect(manifestError(() => validateManagedPolicyManifest(historyDuplicate)).code).toBe("duplicate")
  })

  test("detects missing cases against the current catalog and baseline", async () => {
    const manifest = buildManagedPolicyManifest()
    const missing = clone(manifest)
    const removed = missing.cases.splice(3, 1)[0]!
    expect(manifestError(() => assertManagedPolicyManifestFresh(missing)).code).toBe("missing")
    expect(manifestError(() => assertManagedPolicyManifestFresh(missing)).message).toContain(removed.id)
    const issues = checkManagedPolicyManifest({
      manifest: missing,
      baseline: await readJson("../manifest/managed-policy-baseline.v1.json"),
      current: manifest,
    })
    expect(issues.some((issue) => issue.code === "missing" && issue.message.includes(removed.id))).toBe(true)
    expect(issues.every((issue) => issue.code === "missing")).toBe(true)
  })

  test("detects unexpected extra cases", () => {
    const manifest = buildManagedPolicyManifest()
    const extra = clone(manifest)
    const source = extra.cases.find((row) => row.kind === "chat")!
    extra.cases.push({ ...clone(source), id: "BIN-99-extra" })
    expect(manifestError(() => assertManagedPolicyManifestFresh(extra)).code).toBe("unexpected")
    expect(manifestError(() => assertManagedPolicyManifestFresh(extra)).message).toContain("BIN-99-extra")
  })

  test("detects changed IDs, outcomes, and summaries", async () => {
    const manifest = buildManagedPolicyManifest()
    const changed = clone(manifest)
    const target = changed.cases.find((row) => row.kind === "chat" && row.id === "BIN-04-ask")
    if (target?.kind !== "chat") throw new Error("missing BIN-04-ask")
    target.expect.match.source = "changed outcome"
    expect(manifestError(() => assertManagedPolicyManifestFresh(changed)).code).toBe("changed")
    expect(manifestError(() => assertManagedPolicyManifestFresh(changed)).message).toContain("BIN-04-ask")

    const summary = clone(manifest)
    summary.groups.CFG += 1
    summary.groups.BIN -= 1
    summary.digest = manifestContentDigest({
      groups: summary.groups,
      matrix: summary.matrix,
      zsh: summary.zsh,
      cases: summary.cases,
      history: summary.history,
    })
    expect(manifestError(() => assertManagedPolicyManifestFresh(summary)).code).toBe("changed")
    expect(manifestError(() => assertManagedPolicyManifestFresh(summary)).message).toContain("groups")

    const baseline = await readJson("../manifest/managed-policy-baseline.v1.json")
    const changedBaseline = clone(baseline) as ManagedPolicyManifest
    const baselineCase = changedBaseline.cases.find((row) => row.id === "CUS-01-git-allow")
    if (baselineCase?.kind !== "chat") throw new Error("missing CUS-01-git-allow")
    baselineCase.expect.attribution = "changed"
    baselineCase.expect.match.source = "changed"
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, changedBaseline)).code).toBe("changed")
  })

  test("detects stale manifests and stale schema", async () => {
    const manifest = buildManagedPolicyManifest()
    const stale = clone(manifest)
    stale.digest = "0".repeat(64)
    expect(manifestError(() => assertManagedPolicyManifestFresh(stale)).code).toBe("stale")
    const issues = checkManagedPolicyManifest({ manifest: stale, current: manifest })
    expect(issues).toEqual([{ code: "stale", message: expect.any(String) }])

    const staleSchemaIssues = checkManagedPolicyManifest({
      manifest,
      current: manifest,
      schema: { type: "object" },
    })
    expect(staleSchemaIssues.map((issue) => issue.code)).toEqual(["schema"])
  })

  test("detects mismatched and malformed source revisions", async () => {
    const manifest = buildManagedPolicyManifest()
    const mismatch = clone(manifest)
    mismatch.source.recordedRevision = "f".repeat(40)
    expect(manifestError(() => assertManagedPolicySource(mismatch)).code).toBe("revision")
    const issues = checkManagedPolicyManifest({ manifest: mismatch, current: manifest })
    expect(issues.map((issue) => issue.code)).toEqual(["revision"])

    const baseline = await readJson("../manifest/managed-policy-baseline.v1.json")
    const baselineRevision = clone(baseline) as ManagedPolicyManifest
    baselineRevision.source.recordedRevision = "e".repeat(40)
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, baselineRevision)).code).toBe("revision")
    const baselineIssues = checkManagedPolicyManifest({
      manifest,
      current: manifest,
      baseline: baselineRevision,
    })
    expect(baselineIssues.map((issue) => issue.code)).toEqual(["revision"])

    const malformed = clone(manifest)
    malformed.source.files.fixture = "not-a-sha"
    expect(manifestError(() => validateManagedPolicyManifest(malformed)).code).toBe("invalid")

    const unknownField = { ...clone(manifest), extra: true }
    expect(manifestError(() => validateManagedPolicyManifest(unknownField)).code).toBe("invalid")
  })
})

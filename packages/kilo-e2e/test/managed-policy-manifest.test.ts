import { describe, expect, test } from "bun:test"
import {
  assertManagedPolicyBaseline,
  assertManagedPolicyManifestFresh,
  assertManagedPolicySource,
  buildManagedPolicyManifest,
  buildManagedPolicyManifestDocument,
  checkManagedPolicyManifest,
  manifestContentDigest,
  manifestLegacyContentDigest,
  managedPolicyJsonSchema,
  ManifestError,
  validateManagedPolicyManifest,
  type ManagedPolicyManifest,
} from "../src/managed-policy/manifest"
import { V1_SOURCE } from "../src/managed-policy/revision"
import { buildGaCatalog } from "../src/managed-policy/ga"
import {
  buildChatScenarios,
  buildUiScenarios,
  cloudHistoryScenarios,
  listManagedPolicyScenarios,
  reload,
  ZSH_SCENARIO_SELECTORS,
} from "../src/managed-policy/scenarios"
import { v2CaseSupport, v2ToolSupportIssues } from "../src/managed-policy/v2-compat"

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

function withDigest(manifest: ManagedPolicyManifest): ManagedPolicyManifest {
  manifest.digest = manifestContentDigest(manifest)
  return manifest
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
    expect(manifest.cases).toEqual(baseline.cases)
    expect(manifest.history).toEqual(baseline.history)
    expect(manifest.groups).toEqual(baseline.groups)
    expect(manifest.matrix).toEqual(baseline.matrix)
    expect(manifest.zsh).toEqual(baseline.zsh)
    expect(manifest.v2).toEqual(baseline.v2)
    expect(manifest.source).toEqual(baseline.source)
    expect(manifest.context).toEqual(baseline.context)
    expect(manifestLegacyContentDigest(manifest)).toBe(baseline.digest)
    expect(manifest.ga?.enrollment.map((entry) => entry.id)).toHaveLength(10)
    expect(manifest.ga?.compatibility.map((entry) => entry.id)).toHaveLength(8)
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
    expect(manifest.v2.toolSupport.bash).toMatchObject({ name: "shell", direct: true })
    expect(manifest.v2.toolSupport.generate_image).toMatchObject({ direct: false })
    expect(manifest.v2.caseSupport["TOOL-lsp-deny"]).toMatchObject({ status: "not_applicable" })
    expect(manifest.v2.caseSupport["MCP-20-stdio-url-rule-fallback"]).toMatchObject({
      status: "requires_fixture_options",
      fixtureOptions: { stdioMcp: true },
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

    const gaCollision = clone(manifest)
    if (!gaCollision.ga) throw new Error("missing GA catalog")
    gaCollision.ga.enrollment[0]!.id = gaCollision.cases[0]!.id
    withDigest(gaCollision)
    expect(manifestError(() => validateManagedPolicyManifest(gaCollision)).code).toBe("duplicate")
  })

  test("generation rejects GA catalog IDs that collide with cases or history", () => {
    const ga = buildGaCatalog()
    ga.enrollment[0]!.id = "BIN-04-ask"
    expect(() =>
      buildManagedPolicyManifestDocument({
        chat: buildChatScenarios({ base: "$BASE", catalogUrl: "$MCP_CATALOG_URL", otherUrl: "$MCP_OTHER_URL" }),
        ui: buildUiScenarios(),
        reload,
        history: cloudHistoryScenarios,
        selectors: [],
        ga,
      }),
    ).toThrow("Duplicate managed policy case id")
  })

  test("detects missing cases against the current catalog and baseline", async () => {
    const manifest = buildManagedPolicyManifest()
    const missing = withDigest(clone(manifest))
    const removed = missing.cases.splice(3, 1)[0]!
    delete missing.v2.caseSupport[removed.id]
    withDigest(missing)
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
    extra.v2.caseSupport["BIN-99-extra"] = { status: "supported" }
    withDigest(extra)
    expect(manifestError(() => assertManagedPolicyManifestFresh(extra)).code).toBe("unexpected")
    expect(manifestError(() => assertManagedPolicyManifestFresh(extra)).message).toContain("BIN-99-extra")
  })

  test("detects changed IDs, outcomes, and summaries", async () => {
    const manifest = buildManagedPolicyManifest()
    const changed = clone(manifest)
    const target = changed.cases.find((row) => row.kind === "chat" && row.id === "BIN-04-ask")
    if (target?.kind !== "chat") throw new Error("missing BIN-04-ask")
    target.expect.match.source = "changed outcome"
    withDigest(changed)
    expect(manifestError(() => assertManagedPolicyManifestFresh(changed)).code).toBe("changed")
    expect(manifestError(() => assertManagedPolicyManifestFresh(changed)).message).toContain("BIN-04-ask")

    const summary = clone(manifest)
    summary.groups.CFG += 1
    summary.groups.BIN -= 1
    withDigest(summary)
    expect(manifestError(() => assertManagedPolicyManifestFresh(summary)).code).toBe("changed")
    expect(manifestError(() => assertManagedPolicyManifestFresh(summary)).message).toContain("groups")

    const v2Changed = clone(manifest)
    v2Changed.v2.caseSupport["BIN-04-ask"] = { status: "not_applicable", reason: "changed" }
    withDigest(v2Changed)
    expect(manifestError(() => assertManagedPolicyManifestFresh(v2Changed)).code).toBe("changed")
    expect(manifestError(() => assertManagedPolicyManifestFresh(v2Changed)).message).toContain("v2")

    const baseline = (await readJson("../manifest/managed-policy-baseline.v1.json")) as ManagedPolicyManifest
    const changedBaseline = clone(baseline)
    const baselineCase = changedBaseline.cases.find((row) => row.id === "CUS-01-git-allow")
    if (baselineCase?.kind !== "chat") throw new Error("missing CUS-01-git-allow")
    baselineCase.expect.attribution = "changed"
    baselineCase.expect.match.source = "changed"
    withDigest(changedBaseline)
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, changedBaseline)).code).toBe("changed")
  })

  test("validates the manifest self-digest and detects stale manifests and schema", async () => {
    const manifest = buildManagedPolicyManifest()
    const stale = clone(manifest)
    stale.digest = "0".repeat(64)
    expect(manifestError(() => validateManagedPolicyManifest(stale)).code).toBe("stale")
    expect(manifestError(() => assertManagedPolicyManifestFresh(stale)).code).toBe("stale")
    const issues = checkManagedPolicyManifest({ manifest: stale, current: manifest })
    expect(issues[0]?.code).toBe("stale")

    const reordered = clone(manifest)
    reordered.cases.reverse()
    expect(manifestError(() => validateManagedPolicyManifest(reordered)).code).toBe("stale")
    withDigest(reordered)
    expect(manifestError(() => assertManagedPolicyManifestFresh(reordered)).code).toBe("stale")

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
    expect(issues.some((issue) => issue.code === "revision")).toBe(true)

    const baseline = (await readJson("../manifest/managed-policy-baseline.v1.json")) as ManagedPolicyManifest
    const baselineRevision = clone(baseline)
    baselineRevision.source.recordedRevision = "e".repeat(40)
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, baselineRevision)).code).toBe("revision")
    const baselineIssues = checkManagedPolicyManifest({
      manifest,
      current: manifest,
      baseline: baselineRevision,
    })
    expect(baselineIssues.map((issue) => issue.code)).toEqual(["revision"])

    const baselineMetadata = clone(baseline)
    baselineMetadata.source.files.fixture = "d".repeat(40)
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, baselineMetadata)).code).toBe("revision")
    const baselineBaseRevision = clone(baseline)
    baselineBaseRevision.source.baselineRevision = "a".repeat(40)
    expect(manifestError(() => assertManagedPolicyBaseline(manifest, baselineBaseRevision)).code).toBe("revision")

    const malformed = clone(manifest)
    malformed.source.files.fixture = "not-a-sha"
    expect(manifestError(() => validateManagedPolicyManifest(malformed)).code).toBe("invalid")

    const unknownField = { ...clone(manifest), extra: true }
    expect(manifestError(() => validateManagedPolicyManifest(unknownField)).code).toBe("invalid")

    const invalidPattern = clone(manifest)
    const chatCase = invalidPattern.cases.find((row) => row.kind === "chat")
    if (!chatCase || chatCase.kind !== "chat") throw new Error("missing chat case")
    chatCase.expect.match.source = "([unclosed"
    expect(manifestError(() => validateManagedPolicyManifest(invalidPattern)).code).toBe("invalid")
  })

  test("treats empty zsh selectors as zero cases, rejects unknown selectors, and fails unmapped tools", () => {
    const noZsh = buildManagedPolicyManifestDocument({
      chat: buildChatScenarios({ base: "$BASE", catalogUrl: "$MCP_CATALOG_URL", otherUrl: "$MCP_OTHER_URL" }),
      ui: buildUiScenarios(),
      reload,
      history: cloudHistoryScenarios,
      selectors: [],
    })
    expect(noZsh.zsh.ids).toEqual([])
    expect(noZsh.matrix.zsh).toBe(0)

    expect(() =>
      buildManagedPolicyManifestDocument({
        chat: buildChatScenarios({ base: "$BASE", catalogUrl: "$MCP_CATALOG_URL", otherUrl: "$MCP_OTHER_URL" }),
        ui: buildUiScenarios(),
        reload,
        history: cloudHistoryScenarios,
        selectors: ["does-not-exist"],
      }),
    ).toThrow("Unknown scenario selector")

    const issues = v2ToolSupportIssues([
      { id: "NEW-01", kind: "chat", steps: [{ kind: "tool", tool: "new_unmapped_tool" }] },
    ])
    expect(issues).toEqual(["NEW-01: tool new_unmapped_tool has no v2 tool mapping"])

    expect(() =>
      buildManagedPolicyManifestDocument({
        chat: [
          {
            id: "NEW-01",
            title: "Unmapped tool",
            group: "BIN",
            policy: { kind: "document", layers: [] },
            steps: [{ kind: "tool", tool: "new_unmapped_tool", args: "auto" }],
            expect: { kind: "success", match: /Finished NEW-01\./, attribution: "none" },
          },
        ],
        ui: [],
        reload: [],
        history: [],
        selectors: [],
      }),
    ).toThrow("v2 tool compatibility issues")

    const unavailable = v2CaseSupport("TOOL-lsp-deny")
    expect(unavailable.status).toBe("not_applicable")
    expect(unavailable.reason).toContain("lsp")

    const directIssues = v2ToolSupportIssues([
      { id: "NEW-02", kind: "chat", steps: [{ kind: "tool", tool: "generate_image" }] },
    ])
    expect(directIssues).toEqual([
      "NEW-02: tool generate_image is unavailable or Code Mode-only in v2 but the case is not marked not_applicable",
    ])
  })
})

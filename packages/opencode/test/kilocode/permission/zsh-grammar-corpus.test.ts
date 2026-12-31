import { describe, expect, test } from "bun:test"
import {
  loadCorpus,
  loadVersions,
  observeCorpus,
  renderReport,
  reportFile,
} from "../../../script/kilocode/zsh-grammar-report"

const corpus = await loadCorpus()
const versions = await loadVersions()
const observations = await observeCorpus(corpus)

describe("zsh grammar command corpus", () => {
  test("pins the qualified grammar version and non-empty synthetic corpus", () => {
    expect(corpus.version).toBe(1)
    expect(versions.zsh).not.toBe("unknown")
    expect(versions.webTreeSitter).not.toBe("unknown")
    expect(corpus.grammar).toBe(`tree-sitter-zsh@${versions.zsh}`)
    expect(corpus.cases.length).toBeGreaterThan(0)
    expect(corpus.description.toLowerCase()).toContain("synthetic")
  })

  test("uses unique ids and contains no user data or credentials", () => {
    const ids = corpus.cases.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of corpus.cases) {
      expect(item.category.length).toBeGreaterThan(0)
      expect(item.command.length).toBeGreaterThan(0)
      expect(item.command).not.toMatch(/\/(?:Users|home)\/[^/]+\//)
      expect(item.command).not.toMatch(/\b(?:ghp_|gho_|sk-[a-z0-9]|Bearer\s+[A-Za-z0-9])/i)
      if (!item.expect.uncertain) expect(item.expect.commands.length).toBeGreaterThan(0)
      for (const path of item.expect.paths ?? []) {
        expect(typeof path).toBe("string")
        expect(path.length).toBeGreaterThan(0)
      }
    }
  })

  test("matches the real zsh grammar and Core classifier for every case", () => {
    expect(observations.length).toBe(corpus.cases.length)
    for (const [index, item] of corpus.cases.entries()) {
      const observed = observations[index]
      expect(observed).toBeDefined()
      if (!observed) continue
      expect({
        id: item.id,
        grammar: observed.grammar,
        commands: observed.commands,
        uncertain: observed.uncertain,
        paths: observed.paths,
      }).toEqual({
        id: item.id,
        grammar: item.expect.grammar,
        commands: item.expect.commands,
        uncertain: item.expect.uncertain,
        paths: item.expect.paths ?? [],
      })
    }
  })

  test("keeps parse errors fail-closed and findings internally consistent", () => {
    for (const [index, item] of corpus.cases.entries()) {
      const observed = observations[index]
      if (!observed) throw new Error(`Missing observation for ${item.id}`)
      if (observed.grammar === "error") {
        expect(observed.uncertain).toBe(true)
        if (item.syntax === "valid") expect(item.findings).toContain("unsupported")
      }
      if (item.syntax === "invalid") {
        expect(observed.grammar).toBe("error")
        expect(observed.uncertain).toBe(true)
      }
      if (!item.findings?.length) continue
      expect(new Set(item.findings).size).toBe(item.findings.length)
      expect(item.findings.every((finding) => finding === "unsupported" || finding === "misclassified")).toBe(true)
      expect(item.syntax).toBe("valid")
      expect(item.note?.length ?? 0).toBeGreaterThan(0)
      if (item.findings.includes("unsupported")) {
        expect(observed.grammar).toBe("error")
        expect(observed.uncertain).toBe(true)
      }
    }
  })

  test("uses the loaded grammar version in the upstream decision text", () => {
    const report = renderReport(corpus, observations, { ...versions, zsh: "9.9.9" })
    const start = report.indexOf("## Upstream decision")
    const end = report.indexOf("## Case results")
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const decision = report.slice(start, end)
    expect(decision).toContain("tree-sitter-zsh@9.9.9")
    expect(decision).not.toContain(versions.zsh)
  })

  test("keeps the committed report current", async () => {
    const report = renderReport(corpus, observations, versions)
    const committed = await Bun.file(reportFile).text()
    if (committed !== report) {
      throw new Error(
        `zsh-grammar-report.md is stale. Run from packages/opencode: bun script/kilocode/zsh-grammar-report.ts --write`,
      )
    }
    expect(report.endsWith("\n")).toBe(true)
    expect(report).toContain("## Upstream decision")
    expect(report).toContain("stay upstream")
  })
})

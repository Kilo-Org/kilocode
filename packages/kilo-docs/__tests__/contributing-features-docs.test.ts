import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const features = path.join(root, "pages/contributing/features")

function page(name: string): string {
  return fs.readFileSync(path.join(features, name), "utf8")
}

function section(content: string, heading: string, nextHeading?: string): string {
  const start = content.indexOf(heading)
  expect(start, heading).toBeGreaterThanOrEqual(0)
  if (!nextHeading) return content.slice(start)
  const end = content.indexOf(nextHeading, start)
  expect(end, nextHeading).toBeGreaterThan(start)
  return content.slice(start, end)
}

describe("contributing feature documentation", () => {
  it("documents shipped cloud organization guardrails and rejects the stale proposal claim", () => {
    const enterprise = page("enterprise-mcp-controls.md")

    expect(enterprise).not.toContain(
      "Proposal - no matching organization MCP allowlist implementation exists yet",
    )
    expect(enterprise).not.toMatch(/no matching organization MCP allowlist implementation/i)
    expect(enterprise).toMatch(/Status[\s\S]*Partial - cloud organization guardrails/)
    expect(enterprise).toContain("organization_guardrails")
    expect(enterprise).toContain("organization_mcp_connect_events")
    expect(enterprise).toContain("`off`")
    expect(enterprise).toContain("`shadow`")
    expect(enterprise).toContain("`enforce`")
    expect(enterprise).toMatch(/admin dashboard allowlist and audit log/i)
    expect(enterprise).toContain("Member policy `GET` endpoint")
    expect(enterprise).toContain("Connection-report `POST` endpoint")
    expect(enterprise).toContain("Admin tRPC CRUD/approval routes")
    expect(enterprise).toContain("## Historical design")
    expect(enterprise).toMatch(/dashboard-managed member configuration[\s\S]*unshipped historical design/i)
    expect(enterprise).toContain("organization_member_mcp_configs")
  })

  it("documents shipped onboarding capabilities and telemetry while keeping remaining work as roadmap", () => {
    const onboarding = page("onboarding-improvements.md")
    const current = section(onboarding, "## Current implementation", "## Roadmap requirements")
    const roadmap = section(onboarding, "## Roadmap requirements", "## Proposed welcome-screen extension")
    const proposed = section(onboarding, "## Proposed analytics", "## Future work")

    for (const event of [
      "Work Style Onboarding Shown",
      "Work Style Selected",
      "Onboarding Started",
      "Onboarding Shown",
      "Onboarding Step Deferred",
      "Onboarding Step Skipped",
    ]) {
      expect(current, event).toContain(event)
    }
    expect(current).toContain("| Work-style onboarding | Current |")
    expect(current).toContain("| Agent Manager intro/splash | Current |")
    expect(current).toContain("kilo-code.new.experimental.agentManagerSplash")
    expect(current).toContain("| Onboarding telemetry | Current |")

    expect(roadmap).toContain("| Starter prompt cards | Planned |")
    expect(roadmap).toContain("| Interactive tutorial | Planned |")
    expect(roadmap).toContain("| In-product changelog | Planned |")
    expect(roadmap).toContain("| Kilo provider settings layout | Planned |")
    expect(proposed).toContain("The only shipped onboarding telemetry events are the VS Code and JetBrains events listed under Current implementation")
    expect(proposed).toContain("`Onboarding Step Skipped`")
    expect(proposed).toMatch(/funnel and engagement events below remain unimplemented roadmap items/i)
    expect(proposed).not.toContain("Onboarding Completed")
    expect(proposed).not.toContain("Onboarding Skipped")
  })

  it("documents shipped session termination classification and metric aggregates as current", () => {
    const observability = page("agent-observability.md")
    const current = section(observability, "## Current implementation", "## Roadmap")
    const roadmap = section(observability, "## Roadmap", "## Operational metrics roadmap")
    const sessionMetrics = section(observability, "### Session metrics", "### Alert policy")

    expect(current).toContain("| Session termination classification | Current |")
    expect(current).toContain("| Session metric aggregates | Current |")
    for (const reason of ["completed", "error", "interrupted", "abandoned", "unknown"]) {
      expect(current, reason).toContain(`\`${reason}\``)
    }
    for (const field of [
      "session duration",
      "time to first response",
      "turns",
      "steps",
      "tool calls",
      "tool errors",
      "stuck tool calls",
      "tokens",
      "cost",
      "compaction counts",
    ]) {
      expect(sessionMetrics.toLowerCase(), field).toContain(field)
    }

    expect(roadmap).not.toContain("Session termination classification")
    expect(observability).not.toContain("Session termination classification | Planned")
  })

  it("documents the auto-routing benchmark and implemented autonomous CLI flags", () => {
    const benchmarking = page("benchmarking.md")
    const current = section(benchmarking, "## Current evidence", "## Roadmap")

    expect(current).toContain("| Cloud auto-routing benchmark | Current service |")
    expect(current).toContain("| Autonomous CLI invocation | Current |")
    expect(current).toContain("auto-routing-benchmark")
    expect(current).toContain("classifier and decider benchmarks")
    expect(current).toContain("kilo run --format json --auto")
    expect(current).toContain("kilo-auto/efficient")
    expect(current).toContain("kilo-auto/frontier")
    expect(current).toContain("routing tables")
    expect(benchmarking).toContain("`kilo run --auto` and `kilo --auto` are implemented and documented")
    expect(benchmarking).not.toContain(
      "Do not document `opik harbor run -a kilo`, `kilo --auto`, or `kilo run --auto`",
    )
    expect(benchmarking).toContain("Do not document `opik harbor run -a kilo` or private `kilo-bench`")
  })

  it("keeps feature index statuses aligned with updated pages", () => {
    const index = page("index.md")

    expect(index).toContain(
      "| [Enterprise MCP Controls](/docs/contributing/features/enterprise-mcp-controls) | Partial |",
    )
    expect(index).toContain(
      "| [Onboarding Improvements](/docs/contributing/features/onboarding-improvements) | Partial |",
    )
    expect(index).toContain(
      "| [Agent Observability](/docs/contributing/features/agent-observability) | Partial |",
    )
    expect(index).toContain(
      "| [Benchmarking](/docs/contributing/features/benchmarking) | Partial |",
    )
    expect(index).not.toContain("| Proposal |")
  })
})

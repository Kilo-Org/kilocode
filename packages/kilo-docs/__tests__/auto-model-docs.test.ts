import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const readPage = (relative: string) => fs.readFileSync(path.join(root, relative), "utf8")

describe("auto model documentation", () => {
  const page = readPage("pages/code-with-ai/agents/auto-model.md")

  it("describes server-side per-request platform routing without the retired version gate", () => {
    expect(page).toContain(
      "Kilo Gateway resolves requests server-side: the Efficient and Frontier tiers route each request using your session context and the tier's benchmarked model pool, while Free selects a free model per session",
    )
    expect(page).toContain(
      "Routing happens server-side; the client does not perform a static mode lookup. Efficient and Frontier route per request, while Free selects a model per session.",
    )
    expect(page).not.toContain("v5.2.3")
    expect(page).not.toContain("v1.0.15")
    expect(page).not.toContain("automatic mode-based switching")
    expect(page).not.toContain("based on your current mode")
  })

  it("documents custom router entry limits and per-entry thinking variants", () => {
    expect(page).toContain("up to 20 model entries")
    expect(page).toContain("Each entry is a gateway model or a client provider/model entry")
    expect(page).toContain(
      "Thinking variants are tracked and evaluated per entry and do not consume separate entry slots.",
    )
    expect(page).not.toContain("counts as separate entries")
    expect(page).not.toContain("model and thinking-variant pairs")
  })

  it("documents benchmark linking, local evals, stale serving, and pool-scoped fallback", () => {
    expect(page).toContain(
      "Client entries can either link to a platform benchmark with the `measuredAs` field (or `--measured-as` on the CLI) or be evaluated locally with `kilo auto eval`.",
    )
    expect(page).toContain("Evaluation status is tracked per thinking variant.")
    expect(page).toContain(
      "Measurements from an older engine identity keep serving with a stale flag while a fresh evaluation runs; `stale_engine_identity` is an evaluation-upload error rather than a routing failure.",
    )
    expect(page).toContain("the pool entry used first when a routing decision is null or selects an unservable entry")
    expect(page).toContain(
      "If a routing decision is null or selects an unservable entry, the request falls back to the router's default model and then to other usable pool entries in saved order. It never routes outside the pool, and fails with `custom_router_unavailable` only when no pool entry can serve the request.",
    )
    expect(page).not.toContain("New entries are benchmarked before they serve traffic")
    expect(page).not.toContain(
      "If the selected entry is unservable or the router has a stale engine identity that needs a fresh evaluation, the request fails with an explicit error instead of silently falling back to another model.",
    )
  })

  it("documents platform routing defaults, clearing overrides, and mode thresholds", () => {
    expect(page).toContain(
      "**Best accuracy per dollar** is the default when no personal or organization setting is configured.",
    )
    expect(page).toContain("choose **Use default setting** to clear your personal override")
    expect(page).toContain("choose **No organization override** to clear the organization override")
    expect(page).toContain(
      "| **Cheapest** | Routes each request to the lowest-cost model that meets the required accuracy threshold for the task |",
    )
    expect(page).not.toContain("| **Cheapest** | Routes each request to the lowest-cost model available |")
  })
})

describe("gateway models and providers documentation", () => {
  it("documents the ordered paid kilo-auto/small fallback targets and policy behavior", () => {
    const page = readPage("pages/gateway/models-and-providers.md")
    expect(page).toContain(
      "The gateway tries `google/gemma-4-26b-a4b-it`, `~openai/gpt-luna-latest`, then `~anthropic/claude-haiku-latest` in order and selects the first target allowed by organization model policy and gateway settings.",
    )
    expect(page).toContain("The request is refused if none of these targets are allowed.")
    expect(page).toContain("| No balance / free account | `google/gemma-4-26b-a4b-it:free` |")
  })
})

describe("model access controls auto routing documentation", () => {
  it("describes custom router entries without treating thinking variants as separate entries", () => {
    const page = readPage("pages/collaborate/enterprise/model-access-controls.md")
    expect(page).toContain(
      "hold pools of up to 20 model entries, with thinking variants tracked and evaluated per entry",
    )
    expect(page).not.toContain("model and thinking-variant pairs")
  })
})

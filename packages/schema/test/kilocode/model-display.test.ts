import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Model } from "@opencode-ai/schema/model"
import { Provider } from "@opencode-ai/schema/provider"

describe("Model display metadata schema", () => {
  test("Model.Fact carries a stable domain-qualified identifier", () => {
    expect(Model.Fact.ast.annotations?.identifier).toBe("Model.Fact")
  })

  test("omits absent display metadata fields when encoding", () => {
    const empty = Model.Info.empty(Provider.ID.make("tinker"), Model.ID.make("base"))
    const encoded = Schema.encodeSync(Model.Info)({
      ...empty,
      description: undefined,
      subtitle: undefined,
      facts: undefined,
    })

    expect("description" in encoded).toBe(false)
    expect("subtitle" in encoded).toBe(false)
    expect("facts" in encoded).toBe(false)
  })

  test("round-trips description, subtitle, and facts", () => {
    const base = Model.Info.empty(Provider.ID.make("tinker"), Model.ID.make("checkpoint"))
    const model = Model.Info.make({
      ...base,
      description: "Inkling 2 Small · Expires: Never · 2026-12-12",
      subtitle: "Inkling 2 Small · Dec 12",
      facts: [
        { label: "Base model", value: "Inkling 2 Small" },
        { label: "Adapter", value: "LoRA r=32" },
      ],
    })

    const encoded = Schema.encodeSync(Model.Info)(model)
    expect(encoded.description).toBe("Inkling 2 Small · Expires: Never · 2026-12-12")
    expect(encoded.subtitle).toBe("Inkling 2 Small · Dec 12")
    expect(encoded.facts).toEqual([
      { label: "Base model", value: "Inkling 2 Small" },
      { label: "Adapter", value: "LoRA r=32" },
    ])

    const decoded = Schema.decodeUnknownSync(Model.Info)(encoded)
    expect(decoded).toEqual(model)
  })
})

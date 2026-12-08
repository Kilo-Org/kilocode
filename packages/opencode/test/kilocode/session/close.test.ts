import { expect, test } from "bun:test"
import { KiloSessionClose } from "../../../src/kilocode/session/close"
import { MessageID } from "../../../src/session/schema"

const model = { providerID: "kilo", modelID: "kilo-auto/free", variant: "high" }
const user = () => ({ id: MessageID.ascending(), model: { ...model } })

test("ordinary tool follow-ups reuse the starting message and requested model", () => {
  const turn = KiloSessionClose.track()
  const start = user()
  turn.observe(start)
  turn.observe(start)
  start.model.modelID = "served/model"
  expect(turn.snapshot()).toEqual({
    turnId: start.id,
    requestedModel: model,
    isAuto: true,
    continuationIds: [],
  })
})

test("compaction and subtask continuation IDs are unique and preserve the starting selection", () => {
  const turn = KiloSessionClose.track()
  const start = user()
  const compact = user()
  const subtask = user()
  turn.observe(start)
  turn.observe(compact)
  turn.observe(compact)
  turn.observe(subtask)
  expect(turn.snapshot()).toEqual({
    turnId: start.id,
    requestedModel: model,
    isAuto: true,
    continuationIds: [compact.id, subtask.id],
  })
})

test("child and later turns cannot inherit another loop's IDs or model", () => {
  const parent = KiloSessionClose.track()
  const child = KiloSessionClose.track()
  const start = user()
  const nested = { ...user(), model: { providerID: "openai", modelID: "gpt-test" } }
  parent.observe(start)
  child.observe(nested)
  expect(parent.snapshot().turnId).toBe(start.id)
  expect(child.snapshot()).toEqual({
    turnId: nested.id,
    requestedModel: nested.model,
    isAuto: false,
    continuationIds: [],
  })
  expect(KiloSessionClose.track().snapshot()).toEqual({})
})

for (const model of [
  { providerID: "kilo", modelID: "kilo-auto/custom/team" },
  { providerID: "kilo", modelID: "kilo-auto/custom/org/team" },
  { providerID: "kilo", modelID: "anthropic/model" },
  { providerID: "other", modelID: "kilo-auto/free" },
]) {
  test(`records selection for ${model.providerID}/${model.modelID}`, () => {
    const turn = KiloSessionClose.track()
    turn.observe({ ...user(), model })
    expect(turn.snapshot().isAuto).toBe(model.providerID === "kilo" && model.modelID.startsWith("kilo-auto/"))
  })
}

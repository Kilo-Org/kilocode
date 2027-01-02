import { expect, spyOn, test } from "bun:test"
import { KiloSessionClose } from "../../../src/kilocode/session/close"
import { MessageID, SessionID } from "../../../src/session/schema"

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

test("an oversized turn ID is omitted while the rest of the close is kept", () => {
  const turn = KiloSessionClose.track()
  const start = { id: MessageID.make("msg_" + "a".repeat(100)), model: { ...model } }
  const next = user()
  turn.observe(start)
  turn.observe(next)
  expect(turn.snapshot()).toEqual({ requestedModel: model, isAuto: true, continuationIds: [next.id] })
})

test("message IDs follow the ingest stem, character and escaped byte rules", () => {
  const ids = [
    ["msg_" + "a".repeat(60), true],
    ["msg_" + "a".repeat(61), false],
    ["msg_" + "é".repeat(30), true],
    ["msg_" + "é".repeat(31), false],
    ["msg_" + '"'.repeat(30), true],
    ["msg_" + '"'.repeat(31), false],
    ["msg_a/b", false],
    ["msg_a\u0000b", false],
    ["prt_a", false],
  ] as const
  for (const [id, ok] of ids) {
    expect<unknown>(KiloSessionClose.hints({ turnId: id }).turnId).toBe(ok ? id : undefined)
  }
})

test("64 continuation IDs are kept and a 65th omits the whole list", () => {
  const turn = KiloSessionClose.track()
  const start = user()
  const rest = Array.from({ length: 65 }, user)
  turn.observe(start)
  for (const item of rest.slice(0, 64)) turn.observe(item)
  turn.observe(rest[0])
  expect(turn.snapshot().continuationIds).toEqual(rest.slice(0, 64).map((item) => item.id))
  turn.observe(rest[64])
  expect(turn.snapshot()).toEqual({ turnId: start.id, requestedModel: model, isAuto: true })
})

test("the tracker stores no continuation ID past 64", () => {
  const turn = KiloSessionClose.track()
  const rest = Array.from({ length: 66 }, user)
  turn.observe(user())
  // The overflow flag hides extra IDs from the close, so count insertions to catch unbounded retention.
  const seen = new Set<unknown>(rest.map((item) => item.id))
  const add = spyOn(Set.prototype, "add")
  for (const item of rest) turn.observe(item)
  const stored = add.mock.calls.map((call) => call[0]).filter((value) => seen.has(value))
  add.mockRestore()
  expect(stored).toEqual(rest.slice(0, 64).map((item) => item.id))
})

test("an invalid continuation ID omits the list and keeps the turn", () => {
  const turn = KiloSessionClose.track()
  const start = user()
  turn.observe(start)
  turn.observe(user())
  turn.observe({ id: MessageID.make("msg_a/b"), model })
  expect(turn.snapshot()).toEqual({ turnId: start.id, requestedModel: model, isAuto: true })
})

test("an invalid variant is omitted and the valid selection is kept", () => {
  const turn = KiloSessionClose.track()
  const start = { id: MessageID.ascending(), model: { providerID: "openai", modelID: "gpt-test", variant: "x\u0000y" } }
  turn.observe(start)
  expect(turn.snapshot()).toEqual({
    turnId: start.id,
    requestedModel: { providerID: "openai", modelID: "gpt-test" },
    isAuto: false,
    continuationIds: [],
  })
})

for (const [label, value] of [
  ["empty", ""],
  ["257 code units", "a".repeat(257)],
  ["C0 control", "a\u001fb"],
  ["DEL", "a\u007fb"],
  ["C1 control", "a\u0085b"],
  ["lone surrogate", "a\ud800b"],
] as const) {
  test(`a model value that is ${label} omits only the requested model`, () => {
    const turn = KiloSessionClose.track()
    const start = { id: MessageID.ascending(), model: { providerID: "openai", modelID: value } }
    turn.observe(start)
    const snap = turn.snapshot()
    expect(snap.turnId).toBe(start.id)
    expect(snap.requestedModel).toBeUndefined()
    expect(snap.continuationIds).toEqual([])
  })
}

test("model values at 256 code units and astral characters are kept", () => {
  const selection = { providerID: "p".repeat(256), modelID: "model-\u{1F600}", variant: "v" }
  expect(KiloSessionClose.hints({ requestedModel: selection }).requestedModel).toEqual(selection)
})

const sessionID = "ses_" + "a".repeat(26)

test("bound keeps a valid close unchanged", () => {
  const close = {
    sessionID,
    parentID: "ses_parent",
    reason: "completed",
    turnId: "msg_a",
    requestedModel: { ...model },
    isAuto: true,
    continuationIds: ["msg_b"],
  }
  expect<unknown>(KiloSessionClose.bound(close)).toStrictEqual(close)
})

test("bound omits wrong-shaped optional fields and never throws", () => {
  const shapes = [
    { isAuto: "yes", turnId: 42, continuationIds: "msg_a" },
    { isAuto: 1, turnId: ["msg_a"], continuationIds: [42], requestedModel: "kilo" },
    { isAuto: null, turnId: {}, continuationIds: { length: 1, 0: "msg_a" }, requestedModel: [] },
    { requestedModel: { providerID: 1, modelID: "m" }, parentID: 7 },
    { requestedModel: { providerID: "p", modelID: { toString: () => "m" } }, continuationIds: [null] },
    { requestedModel: null, continuationIds: null, turnId: null },
  ]
  for (const shape of shapes) {
    expect<unknown>(KiloSessionClose.bound({ sessionID, reason: "completed", ...shape })).toStrictEqual({
      sessionID,
      reason: "completed",
    })
  }
  expect<unknown>(
    KiloSessionClose.bound({
      sessionID,
      reason: "error",
      requestedModel: { providerID: "p", modelID: "m", variant: 3 },
    }),
  ).toStrictEqual({ sessionID, reason: "error", requestedModel: { providerID: "p", modelID: "m" } })
  expect<unknown>(KiloSessionClose.bound({ sessionID, reason: "error", isAuto: false })).toStrictEqual({
    sessionID,
    reason: "error",
    isAuto: false,
  })
})

test("bound drops a close without a valid session ID or reason", () => {
  for (const input of [
    undefined,
    null,
    "close",
    [sessionID, "completed"],
    { reason: "completed" },
    { sessionID, reason: "done" },
    { sessionID, reason: ["completed"] },
    { sessionID: 42, reason: "completed" },
    { sessionID: "msg_a", reason: "completed" },
    { sessionID: ["ses_a"], reason: "completed" },
  ]) {
    expect(KiloSessionClose.bound(input)).toBeUndefined()
  }
})

test("bound keeps any session ID the SessionID schema accepts, such as an imported one", () => {
  const imported = "ses_" + "x".repeat(80)
  const parentID = "ses_a/b"
  expect<unknown>(KiloSessionClose.bound({ sessionID: imported, parentID, reason: "completed" })).toStrictEqual({
    sessionID: imported,
    parentID,
    reason: "completed",
  })
  expect<unknown>(KiloSessionClose.bound({ sessionID, parentID: 7, reason: "completed" })).toStrictEqual({
    sessionID,
    reason: "completed",
  })
})

test("uploadable follows the ingest route's session ID shape", () => {
  expect(KiloSessionClose.uploadable(SessionID.descending())).toBe(true)
  expect(KiloSessionClose.uploadable(sessionID)).toBe(true)
  expect(KiloSessionClose.uploadable("ses_" + "x".repeat(80))).toBe(false)
  expect(KiloSessionClose.uploadable("ses_" + "a".repeat(25))).toBe(false)
  expect(KiloSessionClose.uploadable("sesX" + "a".repeat(26))).toBe(false)
})

test("an oversized continuation list is dropped without reading its items", () => {
  const reads: string[] = []
  const items = new Proxy(
    Array.from({ length: 1000 }, () => "msg_a"),
    {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) reads.push(prop)
        return Reflect.get(target, prop, receiver)
      },
    },
  )
  expect<unknown>(KiloSessionClose.bound({ sessionID, reason: "completed", continuationIds: items })).toStrictEqual({
    sessionID,
    reason: "completed",
  })
  expect(reads).toEqual([])
})

test("an ID over 64 code units is rejected before JSON escaping", () => {
  const original = JSON.stringify
  const calls: unknown[] = []
  JSON.stringify = ((value: unknown, ...rest: []) => {
    calls.push(value)
    return original(value, ...rest)
  }) as typeof JSON.stringify
  try {
    expect(KiloSessionClose.hints({ turnId: "msg_" + "a".repeat(10_000) })).toStrictEqual({})
  } finally {
    JSON.stringify = original
  }
  expect(calls).toEqual([])
})

test("relay normalizes remote closes, drops invalid ones and passes other payloads through", () => {
  const other = { type: "session.updated", properties: { anything: true } }
  expect(KiloSessionClose.relay(other)).toBe(other)
  expect(KiloSessionClose.relay("x")).toBe("x")
  expect(
    KiloSessionClose.relay({
      id: "evt_1",
      type: "session.turn.close",
      properties: { sessionID, reason: "completed", isAuto: "yes", turnId: 42, continuationIds: "msg_a" },
    }),
  ).toStrictEqual({ id: "evt_1", type: "session.turn.close", properties: { sessionID, reason: "completed" } })
  expect(KiloSessionClose.relay({ type: "session.turn.close", properties: { sessionID, reason: 1 } })).toBeUndefined()
  expect(KiloSessionClose.relay({ type: "session.turn.close" })).toBeUndefined()
})

test("relay forwards only the legacy envelope fields of a close", () => {
  expect(
    KiloSessionClose.relay({
      id: "evt_1",
      type: "session.turn.close",
      x: "extra",
      properties: { sessionID, reason: "completed", y: "extra" },
    }),
  ).toStrictEqual({ id: "evt_1", type: "session.turn.close", properties: { sessionID, reason: "completed" } })
})

test("relay keeps any string event ID as the legacy SSE contract allows", () => {
  for (const id of ["abc", "msg_1", ""]) {
    expect(
      KiloSessionClose.relay({ id, type: "session.turn.close", x: 1, properties: { sessionID, reason: "completed" } }),
    ).toStrictEqual({ id, type: "session.turn.close", properties: { sessionID, reason: "completed" } })
  }
})

test("relay drops a close with a missing or non-string event ID and forwards a later valid one unchanged", () => {
  for (const id of [42, undefined, null, { toString: () => "evt_1" }]) {
    expect(
      KiloSessionClose.relay({
        ...(id === undefined ? {} : { id }),
        type: "session.turn.close",
        properties: { sessionID, reason: "completed" },
      }),
    ).toBeUndefined()
  }
  expect(
    KiloSessionClose.relay({
      id: "abc",
      type: "session.turn.close",
      x: 1,
      properties: { sessionID, reason: "completed" },
    }),
  ).toStrictEqual({ id: "abc", type: "session.turn.close", properties: { sessionID, reason: "completed" } })
})

test("a sparse continuation list is dropped instead of emitting null", () => {
  // eslint-disable-next-line no-sparse-arrays
  const sparse = ["msg_a", , "msg_b"]
  expect(1 in sparse).toBe(false)
  const turnId = MessageID.make("msg_t")
  expect(KiloSessionClose.hints({ turnId, continuationIds: sparse })).toStrictEqual({ turnId })
})

for (const [label, value] of [
  ["a kilo provider without a model ID", { providerID: "kilo" }],
  ["a kilo provider with a numeric model ID", { providerID: "kilo", modelID: 7 }],
  ["null", null],
  ["missing", undefined],
  ["a string", "kilo/kilo-auto/free"],
] as const) {
  test(`a tracked model that is ${label} keeps the turn without a requested model or isAuto`, () => {
    const turn = KiloSessionClose.track()
    const start = MessageID.ascending()
    turn.observe({ id: start, model: value })
    expect(turn.snapshot()).toStrictEqual({ turnId: start, continuationIds: [] })
  })
}

test("native returns a valid close as sent whatever its field order and rebuilds only invalid fields", () => {
  const sent = {
    properties: {
      reason: "completed",
      requestedModel: { variant: "high", modelID: "m", providerID: "kilo" },
      continuationIds: ["msg_b", "msg_a"],
      isAuto: false,
      sessionID,
      directory: "/x",
    },
    type: "session.turn.close",
  }
  expect(KiloSessionClose.native(sent)).toBe(sent)
  expect(KiloSessionClose.native({ ...sent, id: "evt_1" })).toStrictEqual({ ...sent, id: "evt_1" })
  const extra = {
    ...sent,
    properties: { ...sent.properties, requestedModel: { modelID: "m", providerID: "kilo", x: 1 } },
  }
  expect(KiloSessionClose.native(extra)).toStrictEqual({
    ...sent,
    properties: { ...sent.properties, requestedModel: { providerID: "kilo", modelID: "m" } },
  })
  const variant = {
    ...sent,
    properties: { ...sent.properties, requestedModel: { modelID: "m", providerID: "kilo", variant: 1 } },
  }
  expect(KiloSessionClose.native(variant)).toStrictEqual({
    ...sent,
    properties: { ...sent.properties, requestedModel: { providerID: "kilo", modelID: "m" } },
  })
  expect(KiloSessionClose.native({ ...sent, id: 7 })).toStrictEqual(sent)
})

import { expect, test } from "bun:test"
import { ConfigNormalize } from "@opencode/core/config/normalize"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Document } from "@opencode/schema/config"

function entries(...modes: NonNullable<KiloConfigPolicy.Info["subagent_delegation"]>[]) {
  return modes.map(
    (value) => new Document({ type: "document", info: new KiloConfigPolicy.Info({ subagent_delegation: value }) }),
  )
}

test("subagent delegation defaults to auto and the last document that sets it wins", () => {
  expect(KiloConfigPolicy.subagentDelegation([])).toBe("auto")
  expect(KiloConfigPolicy.subagentDelegation(entries("only_when_asked"))).toBe("only_when_asked")
  // A project document overrides a global one.
  expect(KiloConfigPolicy.subagentDelegation(entries("only_when_asked", "prefer_parallel"))).toBe("prefer_parallel")
  // A nearer document that leaves the key unset does not clear an earlier value.
  expect(
    KiloConfigPolicy.subagentDelegation([
      ...entries("prefer_parallel"),
      new Document({ type: "document", info: new KiloConfigPolicy.Info({}) }),
    ]),
  ).toBe("prefer_parallel")
})

test("subagent delegation accepts only the documented modes and reports anything else", () => {
  for (const mode of ["only_when_asked", "auto", "prefer_parallel"] as const)
    expect(KiloConfigPolicy.parse({ subagent_delegation: mode }, {})?.subagent_delegation).toBe(mode)
  expect(KiloConfigPolicy.parse({}, {})?.subagent_delegation).toBeUndefined()
  const diagnostics: ConfigNormalize.Diagnostic[] = []
  const parsed = KiloConfigPolicy.parse({ subagent_delegation: "sometimes" }, {}, (diagnostic) =>
    diagnostics.push(diagnostic),
  )
  expect(parsed?.subagent_delegation).toBeUndefined()
  expect(diagnostics).toEqual([
    {
      kind: "invalid",
      path: ["subagent_delegation"],
      message: expect.stringContaining("only_when_asked"),
    },
  ])
})

test("subagent delegation is a known top-level key, so a settings write is allowed", () => {
  expect(KiloConfigPolicy.known.has("subagent_delegation")).toBe(true)
})

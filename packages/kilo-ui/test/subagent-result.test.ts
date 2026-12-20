import { expect, test } from "bun:test"
import { subagentResult } from "../src/components/subagent-result"

test("shows the unwrapped result when no child session is available", () => {
  expect(subagentResult("<subagent>Final response</subagent>", true, false)).toBe("Final response")
  expect(subagentResult("Plain final response", true, false)).toBe("Plain final response")
})

test("hides output when the child session is available or still starting", () => {
  expect(subagentResult("<subagent>Final response</subagent>", true, true)).toBe("")
  expect(subagentResult("Background start instruction", false, false)).toBe("")
})

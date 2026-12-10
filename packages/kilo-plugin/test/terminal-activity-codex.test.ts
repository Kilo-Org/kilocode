import { expect, test } from "bun:test"
import { screenActivity } from "../src/terminal-activity/screen"

const composer = ["", "", "› Ask Codex to do anything", "", "gpt-5.4 default · /fixture"]

test("Codex working above the padded composer remains busy across spinner frames", () => {
  for (const spinner of ["•", "◦"]) {
    expect(screenActivity("codex", [`${spinner} Working (6s • esc to interrupt)`, ...composer])).toBe("busy")
  }
})

test("Codex ignores a quoted working row above a completed reply", () => {
  expect(
    screenActivity("codex", ["• Working (6s • esc to interrupt)", "› Previous prompt", "done 2:11 PM", ...composer]),
  ).toBe("idle")
})

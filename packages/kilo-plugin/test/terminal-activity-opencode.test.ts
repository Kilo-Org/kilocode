import { expect, test } from "bun:test"
import { screenActivity } from "../src/terminal-activity/screen"

test("recognizes OpenCode's eight-cell progress bar throughout its animation", () => {
  for (const bar of ["■⬝⬝⬝⬝⬝⬝⬝", "■■■■■⬝⬝⬝", "⬝⬝⬝⬝⬝⬝⬝⬝"]) {
    expect(screenActivity("opencode", [`${bar}  esc interrupt              tab agents  ctrl+p commands`])).toBe("busy")
  }
})

test("the animations-off marker indicates work only with the interrupt shortcut", () => {
  for (const agent of ["opencode", "kilo"] as const) {
    expect(screenActivity(agent, ["[⋯] esc interrupt              tab agents  ctrl+p commands"])).toBe("busy")
    expect(screenActivity(agent, ["[⋯] esc interrupt"])).toBe("busy")
    expect(screenActivity(agent, ["[⋯]"])).toBe("idle")
  }
})

test("the idle shortcut row and mentions of the interrupt key do not indicate work", () => {
  expect(screenActivity("opencode", ["Press esc interrupt to stop", "tab agents  ctrl+p commands"])).toBe("idle")
  expect(screenActivity("opencode", ["■■■■■⬝⬝⬝  esc interrupt", "", "", "", "", "tab agents  ctrl+p commands"])).toBe(
    "idle",
  )
})

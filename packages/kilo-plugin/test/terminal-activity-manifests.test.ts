import { expect, test } from "bun:test"
import { foreground } from "../src/terminal-activity/foreground"
import { manifestAgent } from "../src/terminal-activity/herdr"
import catalog from "../src/terminal-activity/herdr/catalog.json"
import { screenActivity } from "../src/terminal-activity/observer"

test("recognizes each bundled agent and leaves an ordinary terminal idle", () => {
  for (const name of Object.keys(catalog)) {
    const agent = manifestAgent(name)!
    expect(foreground(`11 11 11 S /usr/bin/${name}`, [11]).get(11)?.agent).toBe(agent)
    expect(screenActivity(agent, ["$ "])).toBe("idle")
  }
  expect(manifestAgent("tail")).toBeUndefined()
})

test("uses agent-specific UI evidence, priority and terminal progress signals", () => {
  expect(screenActivity("droid", ["esc to stop"])).toBe("busy")
  expect(screenActivity("droid", ["esc to stop", "↑↓ navigate  enter select  esc cancel"])).toBe("waiting")
  expect(screenActivity("gemini", ["│ Apply this change"])).toBe("waiting")
  expect(screenActivity("grok", [], "", "4;1;-1")).toBe("busy")
  expect(screenActivity("grok", [], "", "4;0;0")).toBe("idle")
})

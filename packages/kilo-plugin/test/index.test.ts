import { expect, test } from "bun:test"
import { KiloPostPlugins, KiloPlugins } from "../src/index"

test("Gateway modes override built-in agents before config, and post-config steps keep policy, the ceiling, options and the free-tier filter", () => {
  expect(KiloPlugins.map((plugin) => plugin.id)).toEqual([
    "kilocode.handshake",
    "kilocode.auto-approve",
    "kilo.agent",
    "kilocode.plan",
    "kilocode.goal",
    "kilocode.request-identity",
    "kilocode.gateway.managed",
    "kilocode.provider-usage",
    "kilocode.openai",
    "kilocode.marketplace",
    "kilocode.flow",
    "kilocode.remote",
    "kilocode.skill",
    "kilocode.skill-config",
    "kilocode.agent",
    "kilocode.read",
    "kilocode.tool-todo",
    "kilocode.tool-write",
    "kilocode.tool-browser",
    "kilocode.browser-tools",
    "kilocode.tool-notebook",
    "kilocode.chart",
    "kilocode.commit-message",
    "kilocode.privacy",
    "kilocode.settings",
    "kilocode.branch-name",
    "kilocode.agent-manager",
    "kilocode.background-jobs",
    "kilocode.session-drain",
    "kilocode.session-sync",
    "kilocode.recall",
    "kilocode.indexing",
    "kilocode.review",
    "kilocode.question",
    "kilocode.wakeup",
    "kilocode.board",
    "kilocode.recap",
  ])
  expect(KiloPostPlugins.map((plugin) => plugin.id)).toEqual([
    "kilo.agent.ceiling",
    "kilocode.gateway.options",
    "kilocode.gateway.opencode-free-tier",
    "kilocode.request-identity.referer",
    "kilocode.sandbox",
    "kilocode.subagent-delegation",
    "kilocode.soul",
  ])
  expect([...KiloPlugins, ...KiloPostPlugins].every((plugin) => typeof plugin.effect === "function")).toBe(true)
})

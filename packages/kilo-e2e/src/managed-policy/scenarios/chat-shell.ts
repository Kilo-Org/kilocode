import { blocked, customer, done, oneTime, scenario, shell } from "./helpers"
import type { ChatScenario } from "./types"

export function shellInitialScenarios(): ChatScenario[] {
  return [
    scenario(
      "SH-03-command-deny",
      "Shell command deny rule blocks echoed command",
      "SHELL",
      shell({ fallback: "allow", rules: [{ pattern: "echo *", action: "deny" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo blocked", description: "shell probe" } }],
      { kind: "error", match: blocked('Command "echo blocked"'), attribution: "org" },
    ),
    scenario(
      "SH-04-command-ask",
      "Shell command ask rule prompts",
      "SHELL",
      shell({ fallback: "allow", rules: [{ pattern: "echo ask-me", action: "ask" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo ask-me", description: "shell probe" } }],
      { kind: "prompt", match: oneTime, attribution: "org" },
    ),
    scenario(
      "SH-05-fallback-deny",
      "Shell fallback deny blocks unmatched command",
      "SHELL",
      shell({ fallback: "deny", rules: [{ pattern: "echo *", action: "allow" }] }),
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "touch managed-policy-side-effect", description: "shell probe" },
        },
      ],
      { kind: "error", match: /fallback policy\./, attribution: "org" },
      { sideEffectAbsent: true },
    ),
    scenario(
      "SH-01-shell-excluded",
      "Disallowed shell kind blocks shell tool",
      "SHELL",
      shell({ allowed_shells: ["powershell"], fallback: "allow", rules: [] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo shell-probe", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's policy\./, attribution: "org" },
    ),
    scenario(
      "SH-08-chain-deny",
      "Chained command denied when one segment is blocked",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo *", action: "allow" },
          { pattern: "rm *", action: "deny" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo ok && rm -rf nothing", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's policy\./, attribution: "org" },
    ),
    scenario(
      "SH-09-uncertain",
      "Uncertain shell parse denied under fallback deny",
      "SHELL",
      shell({ fallback: "deny", rules: [{ pattern: "echo *", action: "allow" }] }),
      [{ kind: "tool", tool: "bash", args: { command: "echo $(date)", description: "shell probe" } }],
      { kind: "error", match: /blocked by your organization's fallback policy\./, attribution: "org" },
    ),
  ]
}

export function shellRuleOrderScenarios(): ChatScenario[] {
  return [
    scenario(
      "SH-07-shell-rule-order-deny-then-allow",
      "Later shell allow rule overrides an earlier overlapping deny rule",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo *", action: "deny" },
          { pattern: "echo allowed", action: "allow" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo allowed", description: "shell order probe" } }],
      { kind: "success", match: done("SH-07-shell-rule-order-deny-then-allow"), attribution: "none" },
      { absent: /blocked by your organization/i },
    ),
    scenario(
      "SH-07-shell-rule-order-allow-then-deny",
      "Later shell deny rule overrides an earlier overlapping allow rule",
      "SHELL",
      shell({
        fallback: "allow",
        rules: [
          { pattern: "echo allowed", action: "allow" },
          { pattern: "echo *", action: "deny" },
        ],
      }),
      [{ kind: "tool", tool: "bash", args: { command: "echo allowed", description: "shell order probe" } }],
      { kind: "error", match: blocked('Command "echo allowed"'), attribution: "org" },
    ),
  ]
}

export function customerScenarios(): ChatScenario[] {
  return [
    scenario(
      "CUS-01-git-allow",
      "Customer All OS Git allow pattern runs without a prompt",
      "CUSTOMER",
      customer,
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "git status --short", description: "Check repository status" },
        },
      ],
      { kind: "success", match: done("CUS-01-git-allow"), attribution: "none" },
      { absent: /(blocked by your organization|your organization requires)/i },
    ),
    scenario(
      "CUS-02-get-content-strictest-ask",
      "Windows Get-Content allow cannot weaken the All OS ask fallback",
      "CUSTOMER",
      customer,
      [
        {
          kind: "tool",
          tool: "bash",
          args: { command: "Get-Content src/allowed.txt", description: "Read the customer note" },
        },
      ],
      {
        kind: "prompt",
        match: oneTime,
        avoid: /disabled automatic approval/i,
        attribution: "Organization-policy ask — All OS ask fallback wins over Windows Get-Content allow",
      },
      { absent: /blocked by your organization/i },
    ),
  ]
}

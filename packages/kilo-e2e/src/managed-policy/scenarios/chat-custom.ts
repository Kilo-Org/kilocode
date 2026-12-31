import { doc, done, fallbackBlocked, scenario } from "./helpers"
import type { ChatScenario } from "./types"

export function customScenarios(): ChatScenario[] {
  return [
    scenario(
      "CUSTOM-01-plugin-allow",
      "Plugin custom tool is allowed by its source-scoped rule",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_plugin", args: {} }],
      { kind: "success", match: done("CUSTOM-01-plugin-allow"), attribution: "none" },
      { absent: /blocked by your organization/i, fileExists: ["plugin"] },
      { session: "custom-tools" },
    ),
    scenario(
      "CUSTOM-02-project-allow",
      "Project custom tool is allowed by its source-scoped rule",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_file", args: {} }],
      { kind: "success", match: done("CUSTOM-02-project-allow"), attribution: "none" },
      { absent: /blocked by your organization/i, fileExists: ["file"] },
      { session: "custom-tools" },
    ),
    scenario(
      "CUSTOM-03-fallback-deny",
      "Project plugin custom tool hits the fallback deny",
      "CUSTOM",
      doc({
        layer: {
          custom_tools: {
            fallback: "deny",
            rules: [
              { pattern: "lint_plugin*", action: "allow", source: "plugin" },
              { pattern: "lint_file*", action: "allow", source: "project" },
            ],
          },
        },
      }),
      [{ kind: "tool", tool: "lint_plugin_local", args: {} }],
      { kind: "error", match: fallbackBlocked('Tool "lint_plugin_local"'), attribution: "org" },
      { absent: undefined },
      { session: "custom-tools" },
    ),
  ]
}

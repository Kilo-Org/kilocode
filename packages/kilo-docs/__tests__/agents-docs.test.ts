import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/code-with-ai/agents", file), "utf8")

describe("agent documentation", () => {
  it("lists every plan agent edit location in both tabs", () => {
    const usingAgents = read("using-agents.md")
    const toolAccess =
      "Read-only tools plus restricted file editing (plan Markdown files in `.kilo/plans/`, `plans/`, `.plans/`, `.opencode/plans/`, and the global Kilo plans directory)"

    expect(usingAgents.split(toolAccess).length - 1).toBe(2)
    expect(usingAgents).not.toContain("plan files in `.kilo/plans/` only")
  })

  it("lists active code agent tools in both tabs", () => {
    const usingAgents = read("using-agents.md")
    const codeToolAccess =
      "Full access to all tools, including `read`, `edit`, `write`, `glob`, `grep`, `bash`, `task`, `webfetch`, `websearch`, `semantic_search`, `todowrite`, `skill`, `question`, `board_read`, `board_post`, plus tools from MCP servers"

    expect(usingAgents.split(codeToolAccess).length - 1).toBe(2)
    expect(usingAgents).not.toContain(
      "Full access to all tools: `read`, `edit`, `glob`, `grep`, `bash`, `task`, `webfetch`, plus tools from MCP servers",
    )
  })

  it("lists active ask agent tools in both tabs", () => {
    const usingAgents = read("using-agents.md")
    const askToolAccess =
      "Read-only tools (`read`, `glob`, `grep`, `semantic_search`), web tools (`webfetch`, `websearch`), workflow tools (`skill`, `question`), board tools (`board_read`, `board_post`), read-only bash commands (`cat`, `grep`, `git log`, `git diff`, `jq`, etc.), and MCP tools (with user approval). All write operations are blocked."

    expect(usingAgents.split(askToolAccess).length - 1).toBe(2)
    expect(usingAgents).not.toContain("Read-only tools (`read`, `glob`, `grep`), read-only bash commands")
    expect(usingAgents).not.toContain("`read`, `glob`, `grep`, `list`")
  })

  it("documents the headerTimeout provider option", () => {
    const customModels = read("custom-models.md")
    const providerOptions = customModels.slice(
      customModels.indexOf("## Provider-Level Options"),
      customModels.indexOf("## Filtering Available Models"),
    )

    expect(providerOptions).toContain(
      "| `headerTimeout` | `number \\| false` | Timeout in milliseconds for waiting for response headers. OpenAI providers default to `300000`",
    )
    expect(providerOptions).toContain("Set to `false` to disable")
    expect(providerOptions).toContain("The timer stops once headers arrive")
  })

  it("documents the model loading priority that matches runtime resolution", () => {
    const customModels = read("custom-models.md")
    const priority = customModels.slice(customModels.indexOf("## Model Loading Priority"))

    expect(priority).toContain(
      [
        "1. The `--model` (or `-m`) command-line flag",
        "2. Per-agent config (`agent.<name>.model` in `kilo.jsonc`)",
        "3. The last used model from your previous session",
        "4. The global `model` key in your config file",
        "5. Recent models",
        "6. The first available model using an internal priority",
      ].join("\n"),
    )
  })
})

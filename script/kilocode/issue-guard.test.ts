import { afterEach, describe, expect, test } from "bun:test"
import {
  assess,
  comment,
  evidence,
  field,
  guard,
  handle,
  labels,
  reopenComment,
  sections,
  stats,
  strip,
} from "./issue-guard"

const bug = (values: {
  component?: string
  description?: string
  plugins?: string
  version?: string
  steps?: string
  screenshot?: string
  os?: string
  terminal?: string
}) =>
  [
    "### Component",
    "",
    values.component ?? "VS Code extension",
    "",
    "### Description",
    "",
    values.description ?? "_No response_",
    "",
    "### Plugins",
    "",
    values.plugins ?? "_No response_",
    "",
    "### Kilo version",
    "",
    values.version ?? "_No response_",
    "",
    "### Steps to reproduce",
    "",
    values.steps ?? "_No response_",
    "",
    "### Screenshot and/or share link",
    "",
    values.screenshot ?? "_No response_",
    "",
    "### Operating System",
    "",
    values.os ?? "_No response_",
    "",
    "### Terminal",
    "",
    values.terminal ?? "_No response_",
  ].join("\n")

const feature = (description: string, component = "VS Code extension") =>
  [
    "### Feature hasn't been suggested before.",
    "",
    "- [x] I have verified this feature I'm about to request hasn't been suggested before.",
    "",
    "### Describe the enhancement you want to request",
    "",
    description,
    "",
    "### Component",
    "",
    component,
  ].join("\n")

describe("sections", () => {
  test("parses known template headings and keeps nested user headings inside Description", () => {
    const body = bug({
      description: "Main summary.\n\n### Expected behavior\n\nWorks.\n\n### Actual behavior\n\nFails.",
      version: "7.10.0",
      os: "Windows 11",
    })
    const map = sections(body)
    expect(map.get("description")).toContain("### Expected behavior")
    expect(map.get("description")).toContain("### Actual behavior")
    expect(map.get("version")).toBe("7.10.0")
    expect(map.get("os")).toBe("Windows 11")
  })

  test("handles unclosed code fences inside Description without losing later sections", () => {
    const body = bug({
      description: "Enhance Prompt fails.\n\n```text\nError: Unexpected server error",
      version: "7.10.0",
      steps: "1. Open Kilo\n2. Click Enhance Prompt",
      os: "Windows 11 Pro",
    })
    const map = sections(body)
    expect(map.get("version")).toBe("7.10.0")
    expect(map.get("os")).toBe("Windows 11 Pro")
  })
})

describe("field", () => {
  test("distinguishes valid, blank, and junk values", () => {
    expect(field("_No response_", "version")).toBe("blank")
    expect(field("n/a", "plugins")).toBe("blank")
    expect(field("1.\n2.\n3.", "steps")).toBe("blank")

    expect(field("7.10.0", "version")).toBe("valid")
    expect(field("7.10", "version")).toBe("valid")
    expect(field("v1 local build commit ab82cc1e44", "version")).toBe("valid")
    expect(field("1", "version")).toBe("junk")
    expect(field("11223344", "version")).toBe("junk")
    expect(field("qewe", "version")).toBe("junk")

    expect(field("macOS 15.7", "os")).toBe("valid")
    expect(field("Ubuntu 22.04", "os")).toBe("valid")
    expect(field("x", "os")).toBe("junk")
    expect(field("123", "os")).toBe("junk")

    expect(field("1. Actively use Kilo\n2. Randomly crash", "steps")).toBe("valid")
    expect(field("1. a", "steps")).toBe("junk")
    expect(field("asdf", "steps")).toBe("junk")
  })
})

describe("evidence and stats", () => {
  test("detects screenshots, code blocks, and trusted links", () => {
    expect(evidence('<img width="800" src="https://github.com/user-attachments/assets/abc" />')).toBe(true)
    expect(evidence("![error](https://example.com/a.png)")).toBe(true)
    expect(evidence("```ts\nconst x = 123456\n```")).toBe(true)
    expect(evidence("https://github.com/Kilo-Org/kilocode/issues/1")).toBe(true)
    expect(evidence("just plain short text")).toBe(false)
  })

  test("deduplicates repeated words and supports CJK text", () => {
    expect(stats("test test test test test test").unique).toBe(1)
    const zh = stats("安装多个工具后配置文件冲突导致无法保存设置")
    expect(zh.chars).toBeGreaterThanOrEqual(40)
    expect(zh.unique).toBeGreaterThanOrEqual(8)
  })
})

describe("assess", () => {
  test("flags real junk issues as inappropriate (#17484, #17493, #17411, #17377, #16761)", () => {
    expect(assess({ title: "copia", body: bug({ description: "listo" }) }).kind).toBe("inappropriate")
    expect(assess({ title: "11223344", body: bug({ description: "qewe" }) }).kind).toBe("inappropriate")
    expect(assess({ title: "abhishe", body: bug({ description: "uhye" }) }).kind).toBe("inappropriate")
    expect(assess({ title: "GEMINI_API_KEY", body: bug({ description: "no" }) }).kind).toBe("inappropriate")
    expect(assess({ title: "1", body: "" }).kind).toBe("inappropriate")
  })

  test("flags deliberate form-evasion filler across required fields as inappropriate", () => {
    const verdict = assess({
      title: "Not working",
      body: bug({
        description: "It is not working in my vs code",
        version: "1",
        steps: "1. a",
        os: "x",
      }),
    })
    expect(verdict.kind).toBe("inappropriate")
  })

  test("flags junk description as inappropriate even if version and OS are filled", () => {
    const verdict = assess({
      title: "bug",
      body: bug({
        description: "qewe",
        version: "7.10.0",
        os: "Windows 11",
      }),
    })
    expect(verdict.kind).toBe("inappropriate")
  })

  test("flags vague real-prose bug reports with zero template details as clarify (#16445, #16762)", () => {
    const v1 = assess({
      title: "Not working",
      body: bug({ description: "It is not working in my vs code" }),
    })
    expect(v1.kind).toBe("clarify")
    if (v1.kind === "clarify") {
      expect(v1.missing).toEqual(["Kilo version", "Steps to reproduce", "Operating System"])
    }

    const v2 = assess({
      title: "GPT account is not working",
      body: bug({ description: "The GPT account linked to my Kilo account has suddenly stopped working." }),
    })
    expect(v2.kind).toBe("clarify")
  })

  test("accepts screenshot-only descriptions with version and OS (#17461)", () => {
    const verdict = assess({
      title: "Provider error",
      body: bug({
        component: "Kilo Gateway or account",
        description:
          '<img width="803" height="450" alt="Screenshot" src="https://github.com/user-attachments/assets/abc" />',
        version: "7.10",
        os: "Ubuntu 22.04",
      }),
    })
    expect(verdict).toEqual({ kind: "ok" })
  })

  test("accepts detailed standalone descriptions even when optional fields are blank (#17376)", () => {
    const verdict = assess({
      title: "Conflict of configuration files while installing multiple kilo tools.",
      body: bug({
        description:
          "If you install Kilo desktop and the Kilo VS Code extension together, the system generates two conflicting config files: C:\\Users\\XXX\\.kilo\\kilo.jsonc and C:\\Users\\XXX\\.config\\kilo\\kilo.jsonc. Every time you press save you get Not saved: XXX takes precedence over XXX.",
      }),
    })
    expect(verdict).toEqual({ kind: "ok" })
  })

  test("accepts concise bug reports that fill in version, steps, and OS (#17499)", () => {
    const verdict = assess({
      title: "Pressing up arrow deletes your whole message in VS Code extension",
      body: bug({
        description: "Kilo code deletes your message if you press the up arrow",
        version: "7.8.40",
        steps: "1) Spend an hour typing a message\n2) Press up arrow one too many times\n3) Message deleted",
        os: "Windows 11",
      }),
    })
    expect(verdict).toEqual({ kind: "ok" })
  })

  test("accepts CJK bug reports with real details", () => {
    const verdict = assess({
      title: "同时安装多个工具时配置文件冲突",
      body: bug({
        description: "同时安装桌面端和扩展后，保存配置时会提示文件冲突并且无法保存。",
        version: "7.10.0",
        steps: "1. 安装桌面端和扩展\n2. 修改配置并保存",
        os: "Windows 11",
      }),
    })
    expect(verdict).toEqual({ kind: "ok" })
  })

  test("evaluates feature requests, questions, and freeform issues", () => {
    expect(assess({ title: "[FEATURE]:", body: feature("x") }).kind).toBe("inappropriate")
    expect(
      assess({
        title: "[FEATURE]:",
        body: feature("Please add a setting to wrap long lines in markdown code blocks across chat views."),
      }).kind,
    ).toBe("clarify")
    expect(
      assess({
        title: "[FEATURE]: Wrap long lines in code blocks",
        body: feature(
          "Long lines inside rendered Markdown code blocks do not wrap and require horizontal scrolling. Add a setting under Appearance to toggle word wrap.",
        ),
      }),
    ).toEqual({ kind: "ok" })

    expect(assess({ title: "help", body: "### Question\n\nwhy?" }).kind).toBe("inappropriate")
    expect(
      assess({
        title: "Custom Ollama endpoint",
        body: "### Question\n\nHow do I configure a custom Ollama base URL in the CLI config file?",
      }),
    ).toEqual({ kind: "ok" })

    expect(assess({ title: "bug", body: "broken please fix" }).kind).toBe("inappropriate")
    expect(
      assess({ title: "short", body: "Kilo Desktop stopped loading my sessions after updating yesterday." }).kind,
    ).toBe("clarify")
    expect(
      assess({
        title: "Carousel layout drops tabs",
        body: "Kilo Desktop 1.0.0 on macOS. Turning Carousel layout on spreads tabs into one strip and newly opened agent or terminal tabs flash and immediately close themselves. Switching back to stacked layout keeps every tab persistent.",
      }),
    ).toEqual({ kind: "ok" })
  })

  test("always allows issues labeled keep-open", () => {
    expect(assess({ title: "1", body: "", labels: ["keep-open"] })).toEqual({ kind: "ok" })
  })
})

describe("strip, comments, and labels", () => {
  test("removes triage, template, area, and competing guard labels", () => {
    const removed = strip(
      ["bug", "community", "needs-triage", "first-time-contributor", "area:vscode", "needs clarification", "custom"],
      guard.inappropriate,
    )
    expect(removed.sort()).toEqual(
      ["area:vscode", "bug", "community", "first-time-contributor", "needs clarification", "needs-triage"].sort(),
    )
  })

  test("formats markers and keeps label descriptions within GitHub limits", () => {
    expect(comment({ kind: "inappropriate", reason: "empty" })).toContain("<!-- kilo-issue-guard:inappropriate -->")
    expect(comment({ kind: "clarify", reason: "missing", missing: ["Kilo version", "Operating System"] })).toContain(
      "**Kilo version, Operating System**",
    )
    expect(reopenComment()).toContain("<!-- kilo-issue-guard:reopened -->")
    for (const item of labels) expect(item.description.length).toBeLessThanOrEqual(100)
  })
})

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function stub() {
  const calls: { method: string; path: string; body?: string }[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    calls.push({ method, path: url.pathname + url.search, body: init?.body ? String(init.body) : undefined })
    if (method === "GET" && url.pathname.includes("/labels/")) return new Response(null, { status: 404 })
    if (method === "DELETE") return new Response(null, { status: 204 })
    return Response.json({})
  }) as typeof fetch
  return calls
}

describe("handle", () => {
  const item = (overrides: Record<string, unknown> = {}) => ({
    number: 17484,
    title: "copia",
    body: bug({ description: "listo" }),
    state: "open",
    author_association: "NONE",
    labels: [{ name: "bug" }, { name: "needs-triage" }, { name: "area:vscode" }],
    user: { login: "spammer", type: "User" },
    ...overrides,
  })

  test("closes junk issue, labels inappropriate, strips triage labels, and comments", async () => {
    const calls = stub()
    await handle(item(), "opened")
    expect(
      calls.some((c) => c.method === "POST" && c.path.endsWith("/labels") && c.body?.includes(guard.inappropriate)),
    ).toBe(true)
    const deleted = calls.filter((c) => c.method === "DELETE").map((c) => c.path)
    expect(deleted.some((p) => p.endsWith("/labels/bug"))).toBe(true)
    expect(deleted.some((p) => p.endsWith("/labels/needs-triage"))).toBe(true)
    expect(deleted.some((p) => p.endsWith("/labels/area%3Avscode"))).toBe(true)
    const patch = calls.find((c) => c.method === "PATCH" && c.path.endsWith("/issues/17484"))
    expect(JSON.parse(patch!.body!)).toEqual({ state: "closed", state_reason: "not_planned" })
    const note = calls.find((c) => c.method === "POST" && c.path.endsWith("/issues/17484/comments"))
    expect(JSON.parse(note!.body!).body).toContain("<!-- kilo-issue-guard:inappropriate -->")
  })

  test("reopens a needs-clarification issue when edited with real details", async () => {
    const calls = stub()
    await handle(
      item({
        number: 16445,
        title: "Not working in VS Code",
        state: "closed",
        labels: [{ name: guard.clarify }],
        body: bug({
          description: "Kilo panel stays blank after clicking the sidebar icon in VS Code.",
          version: "7.10.0",
          steps: "1. Open VS Code\n2. Click Kilo icon in sidebar\n3. Observe blank panel",
          os: "Windows 11",
        }),
      }),
      "edited",
    )
    expect(
      calls.some((c) => c.method === "DELETE" && c.path.endsWith(`/labels/${encodeURIComponent(guard.clarify)}`)),
    ).toBe(true)
    const added = calls.find((c) => c.method === "POST" && c.path.endsWith("/issues/16445/labels"))
    expect(JSON.parse(added!.body!).labels).toEqual(["community", "needs-triage"])
    const patch = calls.find((c) => c.method === "PATCH" && c.path.endsWith("/issues/16445"))
    expect(JSON.parse(patch!.body!)).toEqual({ state: "open", state_reason: "reopened" })
  })

  test("never auto-reopens an issue closed as inappropriate", async () => {
    const calls = stub()
    await handle(
      item({
        state: "closed",
        labels: [{ name: guard.inappropriate }],
        body: bug({
          description: "Edited later with a long description trying to reopen the spam issue.",
          version: "7.10.0",
          steps: "1. Open Kilo\n2. Edit issue",
          os: "macOS 15",
        }),
      }),
      "edited",
    )
    expect(calls).toEqual([])
  })

  test("skips maintainers, bots, and dry runs", async () => {
    const calls = stub()
    await handle(item({ author_association: "MEMBER" }), "opened")
    await handle(item({ user: { login: "helper[bot]", type: "Bot" } }), "opened")
    await handle(item(), "opened", true)
    expect(calls).toEqual([])
  })
})

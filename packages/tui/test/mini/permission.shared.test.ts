import { describe, expect, test } from "bun:test"
import {
  createPermissionBodyState,
  permissionAlwaysLines,
  permissionCancel,
  permissionEscape,
  permissionInfo,
  permissionOptions,
  permissionReject,
  permissionRun,
  permissionShift,
} from "../../src/mini/permission.shared"
import type { MiniPermissionRequest } from "../../src/mini/types"
import { canonicalToolPart } from "./fixture/tool-part"

function req(input: Partial<MiniPermissionRequest> = {}): MiniPermissionRequest {
  return {
    id: "perm-1",
    sessionID: "session-1",
    action: "read",
    resources: [],
    metadata: {},
    save: [],
    ...input,
  }
}

function body() {
  return createPermissionBodyState(req())
}

describe("run permission shared", () => {
  test("replies immediately for allow once", () => {
    const out = permissionRun(body(), "perm-1", "once")

    expect(out.reply).toEqual({
      sessionID: "session-1",
      requestID: "perm-1",
      decision: "once",
    })
  })

  test("normalizes initial selection when once is unavailable", () => {
    const state = createPermissionBodyState(
      req({
        save: ["src/*"],
        approval: {
          cause: "organization-policy",
          revision: 2,
          capabilities: { human: true, once: false, always: true, revalidate: true },
        },
      }),
    )
    expect(state.selected).toBe("always")
    expect(
      permissionShift({ ...state, selected: "once" }, 1, permissionOptions("permission", state)).selected,
    ).toBe("always")
    const rejectOnly = createPermissionBodyState(
      req({
        save: [],
        approval: {
          cause: "organization-policy",
          revision: 2,
          capabilities: { human: true, once: false, always: false, revalidate: true },
        },
      }),
    )
    expect(rejectOnly.selected).toBe("reject")
    expect(permissionShift(rejectOnly, 1, permissionOptions("permission", rejectOnly)).selected).toBe("reject")
  })

  test("honors one-time human approval capabilities and interactive replies", () => {
    const state = createPermissionBodyState(
      req({
        save: ["src/*"],
        message: "Your organization requires a one-time approval for this action.",
        approval: {
          cause: "organization-policy",
          revision: 2,
          capabilities: { human: true, once: true, always: false, revalidate: true },
        },
      }),
    )
    expect(permissionOptions("permission", state)).toEqual(["once", "reject"])
    expect(permissionRun(state, "perm-1", "always").state.stage).toBe("permission")
    expect(permissionRun(state, "perm-1", "once").reply).toMatchObject({
      decision: "once",
      interactive: true,
    })
    expect(permissionReject(state, "perm-1")).toMatchObject({ decision: "reject", interactive: true })
  })

  test("requires confirmation for allow always", () => {
    const next = permissionRun(body(), "perm-1", "always")
    expect(next.state.stage).toBe("always")
    expect(next.state.selected).toBe("confirm")
    expect(next.reply).toBeUndefined()

    expect(permissionRun(next.state, "perm-1", "confirm").reply).toEqual({
      sessionID: "session-1",
      requestID: "perm-1",
      decision: "always",
    })

    expect(permissionRun(next.state, "perm-1", "cancel").state).toMatchObject({
      stage: "permission",
      selected: "always",
    })
  })

  test("builds trimmed reject replies and stage transitions", () => {
    const next = permissionRun(body(), "perm-1", "reject")
    expect(next.state.stage).toBe("reject")

    const out = permissionReject({ ...next.state, message: "  use rg  " }, "perm-1")
    expect(out).toEqual({
      sessionID: "session-1",
      requestID: "perm-1",
      decision: "reject",
      message: "use rg",
    })

    expect(permissionCancel(next.state)).toMatchObject({
      stage: "permission",
      selected: "reject",
    })

    expect(permissionEscape(body())).toMatchObject({
      stage: "reject",
      selected: "reject",
    })

    expect(permissionEscape({ ...next.state, stage: "always", selected: "confirm" })).toMatchObject({
      stage: "permission",
      selected: "always",
    })
  })

  test("maps supported permission types into display info", () => {
    expect(
      permissionInfo(
        req({
          action: "shell",
          source: { type: "tool", messageID: "msg-shell", id: "call-shell" },
          tool: canonicalToolPart(
            "shell",
            {
              status: "running",
              input: { command: "git status --short" },
              metadata: {},
            },
            "call-shell",
          ),
        }),
      ),
    ).toMatchObject({
      title: "Shell command",
      lines: ["$ git status --short"],
    })

    expect(
      permissionInfo(
        req({
          action: "external_directory",
          resources: ["/tmp/work/**/*.ts", "/tmp/work/**/*.tsx"],
        }),
      ),
    ).toMatchObject({
      title: "Access external directory /tmp/work",
      lines: ["- /tmp/work/**/*.ts", "- /tmp/work/**/*.tsx"],
    })

    expect(permissionInfo(req({ action: "doom_loop" }))).toMatchObject({
      title: "Continue after repeated failures",
    })

    expect(permissionInfo(req({ action: "custom_tool" }))).toMatchObject({
      title: "Call tool custom_tool",
      lines: ["Tool: custom_tool"],
    })
  })

  test("prefers canonical request metadata over source tool metadata", () => {
    expect(
      permissionInfo(
        req({
          action: "websearch",
          metadata: { provider: "parallel" },
          source: { type: "tool", messageID: "msg-search", id: "call-search" },
          tool: canonicalToolPart(
            "websearch",
            {
              status: "running",
              input: { query: "current releases" },
              metadata: { provider: "exa", retained: true },
            },
            "call-search",
          ),
        }),
      ),
    ).toMatchObject({
      title: 'Web Search via Parallel "current releases"',
      lines: ["Query: current releases"],
    })
  })

  test("uses source patch text when an edit has no generated diff", () => {
    const patch = '*** Begin Patch\n*** Update File: src/index.ts\n@@\n-old\n+const arrow = "→"\n*** End Patch'
    const request = req({
      action: "edit",
      resources: ["src/index.ts"],
      source: { type: "tool", messageID: "msg-edit", id: "call-edit" },
      tool: canonicalToolPart(
        "edit",
        {
          status: "running",
          input: { patchText: patch },
          metadata: {},
        },
        "call-edit",
      ),
    })
    expect(permissionInfo(request)).toMatchObject({
      title: "Edit src/index.ts",
      diff: undefined,
      patch,
    })
    expect(permissionInfo(request, undefined, true)).toMatchObject({
      title: "Edit src/index.ts",
      lines: [patch],
      diff: undefined,
      patch: undefined,
    })
  })

  test("formats always-allow copy for wildcard and explicit patterns", () => {
    expect(permissionAlwaysLines(req({ action: "bash", save: ["*"] }))).toEqual([
      "This will always allow bash for this project.",
    ])

    expect(permissionAlwaysLines(req({ save: ["src/**/*.ts", "src/**/*.tsx"] }))).toEqual([
      "This will always allow the following patterns for this project.",
      "- src/**/*.ts",
      "- src/**/*.tsx",
    ])
  })
})

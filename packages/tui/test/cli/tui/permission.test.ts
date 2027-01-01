import { expect, test } from "bun:test"
import {
  permissionAvailability,
  permissionReplyInput,
  permissionSemanticLabel,
} from "../../../src/routes/session/permission"
import type { PermissionRequest } from "@opencode/client"

test("uses the permission action when a surface has no display title", () => {
  expect(permissionSemanticLabel("shell")).toBe("Permission required: shell")
  expect(permissionSemanticLabel("edit", "Edit fixture.txt")).toBe("Permission required: Edit fixture.txt")
})

const managed = (input: Partial<PermissionRequest> = {}): PermissionRequest => ({
  id: "per",
  sessionID: "ses",
  action: "read",
  resources: ["src/file.ts"],
  save: ["src/*"],
  message: "Your organization requires a one-time approval for this action.",
  approval: {
    cause: "organization-policy",
    revision: 2,
    capabilities: { human: true, once: true, always: false, revalidate: true },
  },
  ...input,
})

test("hides Allow always for a one-time approval and marks human replies interactive", () => {
  expect(permissionAvailability(managed())).toEqual({ once: true, always: false })
  expect(permissionReplyInput(managed(), "once")).toEqual({
    sessionID: "ses",
    requestID: "per",
    decision: "once",
    message: undefined,
    interactive: true,
  })
  expect(managed().message).toContain("one-time approval")
  expect(
    permissionReplyInput(managed({ approval: undefined, message: undefined }), "once"),
  ).toEqual({
    sessionID: "ses",
    requestID: "per",
    decision: "once",
    message: undefined,
  })
})

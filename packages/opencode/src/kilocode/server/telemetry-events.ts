import { Telemetry, TelemetryEvent } from "@kilocode/kilo-telemetry"
import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import * as Optional from "@/kilocode/telemetry"
import { MessageV2 } from "@/session/message-v2"
import type { Session } from "@/session/session"
import { Effect } from "effect"
import type { TelemetryCapturePayload } from "./httpapi/groups/telemetry"

const neutral = new Map([
  ["Marketplace Tab Viewed", []],
  ["Marketplace Install Button Clicked", ["itemType"]],
  ["Work Style Onboarding Shown", []],
  ["Work Style Selected", ["style"]],
  ["Title Button Clicked", ["button", "surface"]],
  ["Agent Manager Opened", ["source"]],
  [
    "Agent Manager Worktree Health",
    [
      "worktrees",
      "orphans",
      "dropped",
      "pruned",
      "degraded",
      "ok",
      "absent-restorable",
      "absent-gone",
      "unregistered",
      "unavailable",
    ],
  ],
  ["Free Models Link Clicked", []],
  ["Create Organization Link Clicked", []],
])
const choices = new Map([
  ["style", new Set(["human-in-the-loop", "autonomous"])],
  ["itemType", new Set(["mcp", "skill", "plugin", "agent"])],
  ["button", new Set(["new_task", "history", "agent_manager", "marketplace", "profile", "settings"])],
  ["surface", new Set(["sidebar_title", "editor_title"])],
  ["source", new Set(["vscode"])],
])
const dialog = new Set([
  "import_branch",
  "project_select",
  "base_branch_select",
  "base_branch_set_default",
  "switch_dialog_tab",
  "sandbox_toggle",
  "version_count",
  "compare_models",
  "create_worktree",
  "import_pull_request",
])
const scoped = new Map([
  [
    "Agent Manager Session Started",
    ["source", "mode", "tool", "existing", "multiVersion", "version", "totalVersions", "durationMs"],
  ],
  ["Agent Manager Session Completed", ["source", "mode"]],
  ["Agent Manager Session Stopped", ["source", "mode"]],
  ["Agent Manager Session Error", ["source", "context"]],
  ["Continue in Worktree", ["source"]],
  [
    "Agent Manager Button Clicked",
    ["button", "surface", "trigger", "action", "destination", "fileCount", "changed", "custom"],
  ],
])

function shape(props: Record<string, unknown> | undefined, fields: readonly string[], anonymous = false) {
  const data: Record<string, unknown> = {}
  for (const field of fields) {
    const value = props?.[field]
    if (anonymous) {
      const list = choices.get(field)
      if (list ? typeof value === "string" && list.has(value) : Number.isSafeInteger(value) && Number(value) >= 0) {
        data[field] = value
      }
      continue
    }
    if (
      typeof value === "boolean" ||
      Number.isSafeInteger(value) ||
      (typeof value === "string" && /^[a-z][a-z_.-]{0,63}$/i.test(value) && !/^(ses|msg|wrk)_/i.test(value))
    )
      data[field] = value
  }
  return data
}

export const forward = Effect.fnUntraced(function* (
  input: typeof TelemetryCapturePayload.Type,
  auth: Auth.Interface,
  config: Config.Interface,
  sessions: Session.Interface,
) {
  if (!Telemetry.isEnabled()) return false
  const { event, properties, target } = input
  const button = properties?.button
  if (
    !target &&
    event === "Agent Manager Button Clicked" &&
    properties?.surface === "configure_worktree_dialog" &&
    typeof button === "string" &&
    dialog.has(button)
  ) {
    return Telemetry.track(event, { button, surface: "configure_worktree_dialog" }, Telemetry.neutral)
  }
  const fields = neutral.get(event)
  if (fields) return !target && Telemetry.track(event, shape(properties, fields, true), Telemetry.neutral)

  const feedback = event === TelemetryEvent.FEEDBACK_SUBMITTED
  const allowed = scoped.get(event)
  if (!target || (!feedback && !allowed)) return false
  if (feedback !== !!target.messageID) return false
  const row = yield* sessions.get(target.sessionID).pipe(Effect.orElseSucceed(() => undefined))
  const instance = yield* InstanceRef
  const workspace = yield* WorkspaceRef
  if (!row || row.directory !== instance?.directory || row.workspaceID !== workspace) return false
  const permit = yield* Optional.session(auth, config, target.sessionID, target.messageID)
  if (!permit) return false
  if (!target.messageID) return Telemetry.track(event, shape(properties, allowed ?? []), permit)
  const rating = properties?.rating
  if (rating !== "up" && rating !== "down" && rating !== "cleared") return false
  const previous = properties?.previousRating
  const message = yield* MessageV2.get({ sessionID: target.sessionID, messageID: target.messageID }).pipe(
    Effect.orElseSucceed(() => undefined),
  )
  if (!message || message.info.role !== "assistant") return false
  const info = message.info
  return Telemetry.trackFeedback(
    {
      providerID: info.providerID,
      modelID: info.modelID,
      variant: info.variant,
      rating,
      ...(previous === "up" || previous === "down" ? { previousRating: previous } : {}),
      ...(info.providerID === "kilo"
        ? { sessionID: info.sessionID, messageID: info.id, parentMessageID: info.parentID }
        : {}),
    },
    permit,
  )
})

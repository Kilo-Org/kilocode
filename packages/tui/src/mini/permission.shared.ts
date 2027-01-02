import type { MiniPermissionRequest, PermissionReply } from "./types"
import { permissionAlwaysLines, permissionOptionLabel, permissionPresentation } from "../util/permission"
import { toolPath } from "./tool"
import { monoPrefix } from "./mono"

export type PermissionStage = "permission" | "always" | "reject"
export type PermissionOption = "once" | "always" | "reject" | "confirm" | "cancel"

export type PermissionBodyState = {
  requestID: string
  sessionID: string
  stage: PermissionStage
  selected: PermissionOption
  message: string
  submitting: boolean
  // kilocode_change start - approval capability availability
  canOnce: boolean
  canAlways: boolean
  requiresHuman: boolean
  // kilocode_change end
}

export type PermissionStep = {
  state: PermissionBodyState
  reply?: PermissionReply
}

// kilocode_change start - derive coarse approval capabilities
export function createPermissionBodyState(
  request: Pick<MiniPermissionRequest, "id" | "sessionID" | "approval" | "save">,
): PermissionBodyState {
  const capabilities = request.approval?.capabilities
  const canOnce = capabilities?.once !== false
  const canAlways = capabilities?.always !== false && (request.save?.length ?? 0) > 0
  return {
    requestID: request.id,
    sessionID: request.sessionID,
    stage: "permission",
    selected: canOnce ? "once" : canAlways ? "always" : "reject",
    message: "",
    submitting: false,
    canOnce,
    canAlways: capabilities?.always !== false,
    requiresHuman: capabilities?.human === true,
  }
}
// kilocode_change end

// kilocode_change start - filter options by approval capabilities
export function permissionOptions(
  stage: PermissionStage,
  availability?: { canOnce?: boolean; canAlways?: boolean },
): PermissionOption[] {
  if (stage === "permission") {
    return [
      ...(availability?.canOnce !== false ? (["once"] as const) : []),
      ...(availability?.canAlways !== false ? (["always"] as const) : []),
      "reject",
    ]
  }
  // kilocode_change end

  if (stage === "always") {
    return ["confirm", "cancel"]
  }

  return []
}

export function permissionInfo(request: MiniPermissionRequest, directory?: string, mono = false) {
  const state = request.tool?.state
  const info = permissionPresentation(
    {
      action: request.action,
      resources: request.resources,
      metadata: request.metadata,
      input: state?.status === "streaming" ? undefined : state?.input,
      toolMetadata: state?.status === "streaming" ? undefined : state?.metadata,
    },
    (value) => toolPath(value, { home: true, directory }),
  )
  if (!mono) return info
  return {
    ...info,
    icon: monoPrefix(info.icon, true),
    lines: [
      ...(info.diff || info.patch ? [info.diff ?? info.patch!] : []),
      ...info.lines.map((line) => monoPrefix(line, true)),
    ],
    diff: undefined,
    patch: undefined,
  }
}

export function permissionLabel(option: PermissionOption): string {
  return permissionOptionLabel(option)
}

export { permissionAlwaysLines }

// kilocode_change start - human interactive reply capability
function permissionReply(
  sessionID: string,
  requestID: string,
  decision: PermissionReply["decision"],
  interactive: boolean,
  message?: string,
): PermissionReply {
  return {
    sessionID,
    requestID,
    decision,
    ...(interactive ? { interactive: true } : {}),
    ...(message && message.trim() ? { message: message.trim() } : {}),
  }
}
// kilocode_change end

export function permissionShift(
  state: PermissionBodyState,
  dir: -1 | 1,
  list = permissionOptions(state.stage, state), // kilocode_change - capability-aware options
): PermissionBodyState {
  if (list.length === 0) {
    return state
  }

  // kilocode_change start - normalize missing selected option
  const current = list.indexOf(state.selected)
  const idx = current < 0 ? (dir > 0 ? 0 : list.length - 1) : (current + dir + list.length) % list.length
  const selected = list[idx]
  // kilocode_change end
  return {
    ...state,
    selected,
  }
}

export function permissionHover(state: PermissionBodyState, option: PermissionOption): PermissionBodyState {
  return {
    ...state,
    selected: option,
  }
}

export function permissionRun(state: PermissionBodyState, requestID: string, option: PermissionOption): PermissionStep {
  if (state.submitting) {
    return { state }
  }

  if (state.stage === "permission") {
    // kilocode_change start - refuse unavailable options
    if (option === "once" && !state.canOnce) return { state }
    if (option === "always" && !state.canAlways) return { state }
    // kilocode_change end
    if (option === "always") {
      return {
        state: {
          ...state,
          stage: "always",
          selected: "confirm",
        },
      }
    }

    if (option === "reject") {
      return {
        state: {
          ...state,
          stage: "reject",
          selected: "reject",
        },
      }
    }

    return {
      state,
      reply: permissionReply(state.sessionID, requestID, "once", state.requiresHuman), // kilocode_change - human interactive reply
    }
  }

  if (state.stage !== "always") {
    return { state }
  }

  if (option === "cancel") {
    return {
      state: {
        ...state,
        stage: "permission",
        selected: "always",
      },
    }
  }

  return {
    state,
    reply: permissionReply(state.sessionID, requestID, "always", state.requiresHuman), // kilocode_change - human interactive reply
  }
}

export function permissionReject(state: PermissionBodyState, requestID: string): PermissionReply | undefined {
  if (state.submitting) {
    return undefined
  }

  return permissionReply(state.sessionID, requestID, "reject", state.requiresHuman, state.message) // kilocode_change - human interactive reply
}

export function permissionCancel(state: PermissionBodyState): PermissionBodyState {
  return {
    ...state,
    stage: "permission",
    selected: "reject",
  }
}

export function permissionEscape(state: PermissionBodyState): PermissionBodyState {
  if (state.stage === "always") {
    return {
      ...state,
      stage: "permission",
      selected: "always",
    }
  }

  return {
    ...state,
    stage: "reject",
    selected: "reject",
  }
}

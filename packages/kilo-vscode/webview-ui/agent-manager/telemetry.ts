import { TelemetryEventName } from "../../src/services/telemetry/types"
import type { TelemetryRequest } from "../src/types/messages/webview-messages"

interface Target {
  postMessage(message: TelemetryRequest): void
}

type Value = string | number | boolean | undefined
type Properties = Record<string, Value>
type Input = Properties | (() => Properties)

export function capture(
  target: Target,
  button: string,
  surface: string,
  properties: Properties = {},
  sessionID?: string,
) {
  target.postMessage({
    type: "telemetry",
    event: TelemetryEventName.AGENT_MANAGER_BUTTON_CLICKED,
    ...(sessionID && { target: { sessionID } }),
    properties: {
      ...properties,
      source: "agent-manager",
      button,
      surface,
    },
  })
}

export function tracker(target: Target, session?: () => string | undefined) {
  const record = (button: string, surface: string, properties?: Properties) =>
    capture(target, button, surface, properties, session?.())
  return {
    track: record,
    click: (button: string, surface: string, action: () => void, properties?: Input) => () => {
      record(button, surface, typeof properties === "function" ? properties() : properties)
      action()
    },
    use:
      <T>(button: string, surface: string, action: (value: T) => void) =>
      (value: T) => {
        record(button, surface)
        action(value)
      },
  }
}

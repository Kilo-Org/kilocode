export interface TelemetryRoute {
  directory: string
  workspace?: string
  sessionID: string
  messageID?: string
}

export function telemetryCapture(url: string, route?: TelemetryRoute) {
  const target = new URL(`${url}/telemetry/capture`)
  if (route) {
    target.searchParams.set("directory", route.directory)
    if (route.workspace) target.searchParams.set("workspace", route.workspace)
  }
  return target
}

/**
 * Build the merged properties object for a telemetry event.
 * Provider properties are included first so event-specific properties can override them.
 */
export function buildTelemetryPayload(
  event: string,
  properties: Record<string, unknown> | undefined,
  providerProperties: Record<string, unknown> | undefined,
  route?: TelemetryRoute,
) {
  return {
    event,
    properties: {
      ...providerProperties,
      ...properties,
    },
    ...(route && { target: { sessionID: route.sessionID, messageID: route.messageID } }),
  }
}

/**
 * Build the Authorization header value for the telemetry endpoint.
 */
export function buildTelemetryAuthHeader(password: string): string {
  return `Basic ${Buffer.from(`kilo:${password}`).toString("base64")}`
}

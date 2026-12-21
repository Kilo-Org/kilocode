// kilocode_change - new file
import { Telemetry, clientSurfaceFromEnv, sanitizeClientFailureReason, type ClientFlow } from "@kilocode/kilo-telemetry"

/**
 * Fire-and-forget client flow failure telemetry. Bounded fields only: the
 * reason is reduced to the kilo-telemetry allowlist before it leaves this
 * process, and the shared consent gate drops the event when telemetry is off.
 * Never throws and never blocks the user operation it annotates.
 */
export function trackClientFlowFailure(flow: ClientFlow, reason: string, httpStatus?: number): void {
  try {
    Telemetry.trackClientFailure({
      surface: clientSurfaceFromEnv(),
      flow,
      reason: sanitizeClientFailureReason(reason),
      ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
    })
  } catch {
    // Telemetry must never break the flow it observes.
  }
}

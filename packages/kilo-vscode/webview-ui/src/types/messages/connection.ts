// Connection states
export type ConnectionState = "connecting" | "connected" | "disconnected" | "error"

// Session status (simplified from backend)
export type SessionStatus = "idle" | "busy" | "retry" | "offline"

// Rich status info for retry countdown and future extensions
export type SessionStatusInfo =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt: number; message: string; next: number }
  | { type: "offline"; message: string }

// Server info
export interface ServerInfo {
  port: number
  version?: string
}

// Device auth flow state: one variant per phase, so a challenge's fields exist only while it is pending
// and a failure's only on the error it belongs to.
export type DeviceAuthState =
  | { status: "idle" }
  | { status: "initiating" }
  | { status: "pending"; code?: string; verificationUrl?: string; expiresIn?: number }
  | { status: "success" }
  | { status: "error"; error?: string; retryAfterSeconds?: number }
  | { status: "cancelled" }

export type DeviceAuthStatus = DeviceAuthState["status"]

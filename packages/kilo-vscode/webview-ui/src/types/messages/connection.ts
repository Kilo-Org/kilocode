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
  | { status: "idle"; kind?: "reconnect" }
  | { status: "initiating"; kind?: "reconnect"; attemptID?: string }
  | {
      status: "pending"
      kind?: "reconnect"
      attemptID?: string
      code?: string
      verificationUrl?: string
      expiresIn?: number
    }
  | { status: "success"; kind?: "reconnect" }
  | { status: "error"; kind?: "reconnect"; error?: string; retryAfterSeconds?: number; reason?: string }
  | { status: "cancelled"; kind?: "reconnect" }

export type DeviceAuthStatus = DeviceAuthState["status"]

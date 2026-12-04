import { execFile } from "child_process"
import type { DeviceAuthPollResponse } from "../types.js"
import { poll } from "./polling.js"
import { initiateDeviceAuth, pollDeviceAuth } from "./device.js"
import { defaultOrganizationId } from "../api/profile.js"
import { resolveClientContext } from "../api/client-context.js"
import { KILO_API_BASE, POLL_INTERVAL_MS } from "../api/constants.js"
import type { AuthOuathResult } from "@kilocode/plugin"

/**
 * TUI-compatible device authorization flow
 *
 * This version is designed to work with the TUI dialog system.
 * It completes the OAuth flow and returns credentials.
 * Resolve the initial organization; the TUI can offer an explicit selection afterward.
 */
export async function authenticateWithDeviceAuthTUI(_inputs?: Record<string, string>): Promise<AuthOuathResult> {
  // Step 1: Initiate device auth
  const authData = await initiateDeviceAuth()
  const { code, verificationUrl, expiresIn } = authData

  // Step 2: Open browser (windowsHide: true prevents cmd.exe flash on Windows)
  const [cmd, ...args] =
    process.platform === "darwin"
      ? ["open", verificationUrl]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", verificationUrl]
        : ["xdg-open", verificationUrl]
  execFile(cmd, args, { windowsHide: true })

  // Step 3: Return instructions and callback for TUI to handle
  return {
    url: verificationUrl,
    instructions: `Open ${verificationUrl} and enter code: ${code}`,
    method: "auto",
    async callback() {
      // Poll for authorization
      const maxAttempts = Math.ceil((expiresIn * 1000) / POLL_INTERVAL_MS)

      const result = await poll<DeviceAuthPollResponse>({
        interval: POLL_INTERVAL_MS,
        maxAttempts,
        pollFn: async () => {
          const pollResult = await pollDeviceAuth(code)

          if (pollResult.status === "approved") {
            return {
              continue: false,
              data: pollResult,
            }
          }

          if (pollResult.status === "denied") {
            return {
              continue: false,
              error: new Error("Authorization denied by user"),
            }
          }

          if (pollResult.status === "expired") {
            return {
              continue: false,
              error: new Error("Authorization code expired"),
            }
          }

          return {
            continue: true,
          }
        },
      })

      if (!result.token || !result.userEmail) {
        return { type: "failed" }
      }

      const token = result.token

      const context = await resolveClientContext({ origin: KILO_API_BASE, token, refresh: true })
      const state = context.state
      const organizationId = (() => {
        // Keep the credential independently of work admission; never choose an alternate on denial.
        if (state.status !== "available") return undefined
        if (state.lockedOrganizationId !== null) {
          return state.lockedOrganization.status === "available" ? state.lockedOrganizationId : undefined
        }
        const selected = context.profile && defaultOrganizationId(context.profile)
        return state.organizations.some((org) => org.id === selected) ? selected : undefined
      })()

      // Return success with OAuth credentials
      return {
        type: "success",
        provider: "kilo",
        refresh: token,
        access: token,
        expires: Date.now() + 365 * 24 * 60 * 60 * 1000, // 1 year
        ...(organizationId && { accountId: organizationId }),
      }
    },
  }
}

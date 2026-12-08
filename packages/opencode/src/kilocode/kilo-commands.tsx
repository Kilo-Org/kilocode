/**
 * Kilo Gateway Commands for TUI
 *
 * Provides /profile and /teams commands that are only visible when connected to Kilo Gateway.
 */

import { createMemo } from "solid-js"
import { useBindings } from "@tui/keymap"
import { useSync } from "@tui/context/sync"
import { useProject } from "@tui/context/project"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { DialogAlert } from "@tui/ui/dialog-alert"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { reconcile } from "solid-js/store"
import type { Organization } from "@kilocode/kilo-gateway"
import { DialogKiloTeamSelect } from "./components/dialog-kilo-team-select.js"
import { DialogKiloProfile } from "./components/dialog-kilo-profile.js"
import { DialogIndexing } from "./components/dialog-indexing.js"
import { DialogProviderUsage } from "./components/dialog-provider-usage.js"
import { indexingEnabled } from "./indexing-feature"
import { refreshBalance } from "./balance-refresh"
import { showAboutDialog } from "./cli/cmd/tui/component/dialog-about.js"

// These types are OpenCode-internal and imported at runtime
type UseSDK = any
type SDK = any

/**
 * Register all Kilo Gateway commands
 * Call this from a component inside the TUI app
 *
 * @param useSDK - OpenCode's useSDK hook (passed from TUI context)
 */
export function registerKiloCommands(useSDK: () => UseSDK) {
  const sync = useSync()
  const project = useProject()
  const dialog = useDialog()
  const sdk = useSDK()
  const toast = useToast()

  // Only show Kilo commands when connected to Kilo Gateway
  const isKiloConnected = createMemo(() => {
    return sync.data.provider_next.connected.includes("kilo")
  })
  const indexing = createMemo(() => indexingEnabled(sync.data.config))

  useBindings(() => ({
    commands: [
      // /remote command
      {
        name: "remote.toggle",
        title: "Toggle remote",
        desc: "Enable or disable remote session relay",
        category: "Kilo",
        slashName: "remote",
        enabled: isKiloConnected(),
        hidden: !isKiloConnected(),
        run: async () => {
          try {
            const current = await sdk.client.remote.status()

            if (current.error || !current.data) {
              dialog.replace(() => <DialogAlert title="Error" message="Failed to fetch remote status." />)
              return
            }

            if (current.data.enabled) {
              await sdk.client.remote.disable()
              toast.show({ message: "Remote disabled", variant: "success" })
            } else {
              const result = await sdk.client.remote.enable()
              if (result.error) {
                const msg = typeof result.error.message === "string" ? result.error.message : "Failed to enable remote."
                dialog.replace(() => <DialogAlert title="Error" message={msg} />)
                return
              }
              toast.show({ message: "Remote enabled", variant: "success" })
            }

            dialog.clear()
          } catch (error) {
            dialog.replace(() => <DialogAlert title="Error" message={`Failed to toggle remote: ${error}`} />)
          }
        },
      },
      // /remote-personal: host this process's personal sessions on the selected personal roster.
      // Only the personal tenant exists; an organization roster cannot be selected. It needs the
      // Kilo sign-in, not the model catalog: a signed-out run shows the server's sign-in error.
      {
        name: "remote.personal",
        title: "Remote: personal roster",
        desc: "Share this process's personal sessions on your personal roster",
        category: "Kilo",
        slashName: "remote-personal",
        run: async () => {
          try {
            toast.show({ message: "Authorize the personal roster in your browser", variant: "info" })
            const result = await sdk.client.remote.enable({ tenant: "personal" })
            if (!result.data?.connected) {
              const message = result.error?.message ?? "Could not connect to the personal roster. Try again."
              dialog.replace(() => <DialogAlert title="Error" message={message} />)
              return
            }
            toast.show({ message: "Personal roster enabled", variant: "success" })
            dialog.clear()
          } catch (error) {
            dialog.replace(() => (
              <DialogAlert title="Error" message={`Failed to enable the personal roster: ${error}`} />
            ))
          }
        },
      },
      {
        name: "remote.disable",
        title: "Stop remote sharing",
        desc: "Stop sharing sessions and cancel any pending remote enable",
        category: "Kilo",
        slashName: "remote-off",
        run: async () => {
          const result = await sdk.client.remote.disable().catch(() => undefined)
          if (result?.data?.enabled !== false) {
            dialog.replace(() => <DialogAlert title="Error" message="Could not stop remote sharing. Try again." />)
            return
          }
          toast.show({ message: "Remote disabled", variant: "success" })
          dialog.clear()
        },
      },

      {
        name: "kilo.usage",
        title: "Plans & usage",
        desc: "View provider plans and quota",
        category: "Kilo",
        slashName: "usage",
        slashAliases: ["plans", "quota"],
        run: () => {
          dialog.replace(() => <DialogProviderUsage />)
        },
      },

      // /profile command. Deliberately not gated on the model catalog: it is the recovery
      // path the sign-in flow points at when the organization profile could not load, which
      // is exactly when "kilo" may be absent from connected. The handler already turns a
      // signed-out 401 into sign-in guidance.
      {
        name: "kilo.profile",
        title: "Profile",
        desc: "View your Kilo Gateway profile",
        category: "Kilo",
        slashName: "profile",
        slashAliases: ["me", "whoami"],
        run: async () => {
          try {
            if (sync.data.config.privacy_mode === true || sync.data.globalConfig.privacy_mode === true) {
              const confirmed = await DialogConfirm.show(
                dialog,
                "Privacy Mode Enabled",
                "Privacy mode is on. Revealing your profile will display your email, name, balance, and team on screen.",
              )
              if (confirmed !== true) return
            }

            // Fetch profile and balance using server endpoint
            const response = await sdk.client.kilo.profile({ scope: "policy" })

            if (response.error || !response.data) {
              const message =
                response.response?.status === 401
                  ? "Kilo did not accept your login. It may have expired or been revoked. Run /connect or `kilo auth login` to sign in again."
                  : "Could not load your Kilo profile. Kilo may be unreachable, try again later."
              dialog.replace(() => <DialogAlert title="Error" message={message} />)
              return
            }

            const { profile, balance, currentOrgId } = response.data

            // Show profile dialog with clickable usage link
            dialog.replace(() => <DialogKiloProfile profile={profile} balance={balance} currentOrgId={currentOrgId} />)
          } catch (error) {
            dialog.replace(() => <DialogAlert title="Error" message={`Failed to fetch profile: ${error}`} />)
          }
        },
      },

      ...(indexing()
        ? [
            {
              name: "kilo.indexing",
              title: "Indexing",
              desc: "Configure codebase indexing",
              category: "Kilo",
              slashName: "indexing",
              slashAliases: ["index", "embedding"],
              run: () => {
                dialog.replace(() => <DialogIndexing useSDK={useSDK} />)
              },
            },
          ]
        : []),

      // /privacy command
      {
        name: "kilo.privacy",
        get title() {
          const active = sync.data.config.privacy_mode === true || sync.data.globalConfig.privacy_mode === true
          return active ? "Disable privacy mode" : "Enable privacy mode"
        },
        desc: "Blur PII (balance, email, etc.) and confirm before showing profile",
        category: "Kilo",
        slashName: "privacy",
        run: async () => {
          const active = sync.data.config.privacy_mode === true || sync.data.globalConfig.privacy_mode === true
          const next = !active
          const updates = [
            sdk.client.config.overlayUpdate({
              scope: "global",
              set: { privacy_mode: next },
            }),
          ]
          if (!next && sync.data.config.privacy_mode === true) {
            updates.push(
              sdk.client.config.overlayUpdate({
                scope: "project",
                unset: [["privacy_mode"]],
              }),
            )
          }
          const responses = await Promise.all(updates)
          const failed = responses.find((r) => r.error)
          if (failed) {
            const status = failed.response?.status ?? "?"
            toast.show({ message: `Failed to update privacy mode (${status})`, variant: "error" })
            return
          }
          const workspace = project.workspace.current()
          const [cfg, global] = await Promise.all([
            sdk.client.config.get({ workspace }),
            sdk.client.global.config.get({}),
          ])
          if (cfg.data && workspace === project.workspace.current()) sync.set("config", reconcile(cfg.data))
          if (global.data) sync.set("globalConfig", reconcile(global.data))
          toast.show({
            message: next ? "Privacy mode enabled" : "Privacy mode disabled",
            variant: "success",
          })
        },
      },

      // /teams command
      {
        name: "kilo.teams",
        title: "Teams",
        desc: "Switch between Kilo Gateway teams",
        category: "Kilo",
        slashName: "teams",
        slashAliases: ["team", "org", "orgs"],
        enabled: isKiloConnected(),
        hidden: !isKiloConnected(),
        run: async () => {
          try {
            // Fetch profile to get organizations
            const response = await sdk.client.kilo.profile({ scope: "policy" })

            if (response.error || !response.data) {
              const message =
                response.response?.status === 401
                  ? "Kilo did not accept your login. It may have expired or been revoked. Run /connect or `kilo auth login` to sign in again."
                  : "Could not load your Kilo teams. Kilo may be unreachable, try again later."
              dialog.replace(() => <DialogAlert title="Error" message={message} />)
              return
            }

            const { profile, currentOrgId } = response.data

            if (!profile.organizations || profile.organizations.length === 0) {
              dialog.replace(() => (
                <DialogAlert
                  title="No Teams Available"
                  message="You're not a member of any teams.\nVisit https://app.kilo.ai to create or join a team."
                />
              ))
              return
            }

            // Show team selection dialog
            dialog.replace(() => (
              <DialogKiloTeamSelect
                organizations={profile.organizations!}
                currentOrgId={currentOrgId}
                hasPersonalAccount={profile.hasPersonalAccount !== false}
                onSelect={async (orgId, signal) => {
                  try {
                    // Switch to team immediately using server endpoint. The picker's signal
                    // aborts when it closes, cancelling an uncommitted switch.
                    const result = await sdk.client.kilo.organization.set(
                      {
                        organizationId: orgId,
                        scope: "policy",
                      },
                      { signal },
                    )
                    if (result.data !== true) {
                      const err = result.error
                      const pendingRevocation =
                        typeof err === "object" && err !== null && "error" in err && err.error === "revocation_pending"
                      const ambiguous =
                        signal.aborted ||
                        (err instanceof DOMException && err.name === "AbortError") ||
                        pendingRevocation ||
                        result.response === undefined ||
                        result.response.status >= 500
                      if (!signal.aborted && ambiguous) {
                        const status = await sdk.client.kilo.authStatus().catch(() => undefined)
                        const committed =
                          status?.data?.authenticated === true &&
                          (status.data.organizationId ?? null) === (orgId ?? null)
                        if (committed) {
                          await sdk.client.instance.dispose()
                          await sync.bootstrap({ fatal: false }).catch(() => undefined)
                          refreshBalance()
                          if (!signal.aborted) {
                            const teamName = orgId
                              ? profile.organizations!.find((o: Organization) => o.id === orgId)?.name
                              : "Personal"
                            toast.show(
                              pendingRevocation
                                ? {
                                    variant: "warning",
                                    message: "Switched organization; revoking the previous grant is still pending.",
                                  }
                                : { variant: "success", message: `Switched to: ${teamName}` },
                            )
                            dialog.clear()
                          }
                          return
                        }
                        void sync.bootstrap({ fatal: false }).catch(() => undefined)
                        refreshBalance()
                        if (status?.data?.authenticated === true && !pendingRevocation) {
                          if (!signal.aborted)
                            toast.show({
                              message: result.error?.message || "Failed to switch team",
                              variant: "error",
                            })
                          return
                        }
                        if (!signal.aborted) {
                          toast.show({
                            variant: "warning",
                            message:
                              "Could not confirm whether the organization switch completed. Account state is refreshing.",
                          })
                          dialog.clear()
                        }
                        return
                      }
                      if (signal.aborted || ambiguous) {
                        void sync.bootstrap({ fatal: false }).catch(() => undefined)
                        refreshBalance()
                      }
                      if (!signal.aborted)
                        toast.show({
                          message: result.error?.message || "Failed to switch team",
                          variant: "error",
                        })
                      return
                    }

                    // The switch committed even if the picker was dismissed while it ran:
                    // reconcile account state without touching the dialog stack.
                    await sdk.client.instance.dispose()
                    await sync.bootstrap({ fatal: false }).catch(() => undefined)
                    refreshBalance()
                    if (signal.aborted) return

                    // Show success toast
                    const teamName = orgId
                      ? profile.organizations!.find((o: Organization) => o.id === orgId)?.name
                      : "Personal"

                    toast.show({
                      message: `Switched to: ${teamName}`,
                      variant: "success",
                    })

                    // Close dialog
                    dialog.clear()
                  } catch (error) {
                    if (signal.aborted) {
                      void sync.bootstrap({ fatal: false }).catch(() => undefined)
                      return
                    }
                    if (error instanceof DOMException && error.name === "AbortError") return
                    toast.show({
                      message: "Failed to switch team",
                      variant: "error",
                    })
                  }
                }}
              />
            ))
          } catch (error) {
            dialog.replace(() => <DialogAlert title="Error" message={`Failed to fetch teams: ${error}`} />)
          }
        },
      },

      // /about command
      {
        name: "kilo.about",
        title: "About",
        desc: "Show version, environment, and diagnostic info",
        category: "Kilo",
        slashName: "about",
        run: () => {
          showAboutDialog(dialog)
        },
      },
    ].map((command) => ({
      namespace: "palette",
      ...command,
    })),
  }))
}

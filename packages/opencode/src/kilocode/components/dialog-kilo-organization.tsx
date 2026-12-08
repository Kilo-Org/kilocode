/**
 * Kilo Gateway Organization Selection Dialog
 *
 * Shows organization selection after OAuth authentication when user has multiple organizations.
 * Pre-selects the first organization by default.
 */

import { onCleanup } from "solid-js"
import { useDialog } from "@tui/ui/dialog"
import { useSync } from "@tui/context/sync"
import { useToast } from "@tui/ui/toast"
import { DialogSelect } from "@tui/ui/dialog-select"
import type { Organization } from "@kilocode/kilo-gateway"
import { getOrganizationOptions, getDefaultOrganizationSelection } from "@kilocode/kilo-gateway/tui"

// These types are OpenCode-internal and imported at runtime
type UseSDK = any
type UseTheme = any
type DialogModel = any

interface DialogKiloOrganizationProps {
  organizations: Organization[]
  userEmail: string
  providerID: string
  hasPersonalAccount?: boolean
  useSDK: () => UseSDK
  useTheme: () => UseTheme
  DialogModel: DialogModel
}

export function DialogKiloOrganization(props: DialogKiloOrganizationProps) {
  const dialog = useDialog()
  const sync = useSync()
  const sdk = props.useSDK()
  const toast = useToast()
  // Closing this picker cancels its switch: the abort drops the request before the server
  // commits, and the closed flag keeps a late continuation from replacing a newer dialog.
  const cancel = new AbortController()
  let closed = false
  onCleanup(() => {
    closed = true
    cancel.abort()
  })

  // Get formatted options with current markers
  const options = getOrganizationOptions(props.organizations, undefined, props.hasPersonalAccount !== false)

  // Pre-select first organization (user requirement)
  const defaultSelection = getDefaultOrganizationSelection(props.organizations)

  return (
    <DialogSelect
      title={`Select Account (${props.userEmail})`}
      options={options}
      current={defaultSelection}
      onSelect={async (option: any) => {
        try {
          const orgId = option.value

          // Update auth to include organization ID using server endpoint
          const result = await sdk.client.kilo.organization.set(
            {
              organizationId: orgId,
              scope: "policy",
            },
            { signal: cancel.signal },
          )
          if (result.data !== true) {
            // The SDK returns { error } (it does not throw) for fetch aborts, transport
            // failures, and post-commit revocation-pending answers. Those outcomes are
            // ambiguous — the switch may have committed — so reconcile against the server
            // before deciding what to tell the user.
            const err = result.error
            const pendingRevocation =
              typeof err === "object" && err !== null && "error" in err && err.error === "revocation_pending"
            const ambiguous =
              cancel.signal.aborted ||
              (err instanceof DOMException && err.name === "AbortError") ||
              pendingRevocation ||
              result.response === undefined ||
              result.response.status >= 500
            if (!closed && ambiguous) {
              const status = await sdk.client.kilo.authStatus().catch(() => undefined)
              const committed =
                status?.data?.authenticated === true && (status.data.organizationId ?? null) === (orgId ?? null)
              if (committed) {
                await sdk.client.instance.dispose()
                await sync.bootstrap({ fatal: false }).catch(() => undefined)
                if (!closed) {
                  toast.show(
                    pendingRevocation
                      ? {
                          variant: "warning",
                          message: "Switched organization; revoking the previous grant is still pending.",
                        }
                      : {
                          variant: "success",
                          message: orgId
                            ? `Switched to ${props.organizations.find((org) => org.id === orgId)?.name ?? "organization"}`
                            : "Switched to personal account",
                        },
                  )
                  dialog.replace(() => <props.DialogModel providerID={props.providerID} />)
                }
                return
              }
              void sync.bootstrap({ fatal: false }).catch(() => undefined)
              if (status?.data?.authenticated === true && !pendingRevocation) {
                if (!closed)
                  toast.show({ message: result.error?.message || "Failed to set organization", variant: "error" })
                return
              }
              if (!closed) {
                toast.show({
                  variant: "warning",
                  message: "Could not confirm whether the organization switch completed. Account state is refreshing.",
                })
                dialog.clear()
              }
              return
            }
            if (closed || ambiguous) void sync.bootstrap({ fatal: false }).catch(() => undefined)
            if (!closed)
              toast.show({ message: result.error?.message || "Failed to set organization", variant: "error" })
            return
          }

          // The switch committed even if the picker was dismissed while it ran: reconcile
          // account state (never the dialog stack) so the catalog cannot stay stale.
          await sdk.client.instance.dispose()
          await sync.bootstrap({ fatal: false }).catch(() => undefined)
          if (closed) return

          // Proceed to model selection
          dialog.replace(() => <props.DialogModel providerID={props.providerID} />)
        } catch (error) {
          if (closed || cancel.signal.aborted) {
            // Aborted after the request was sent: the switch may have committed, so re-read
            // account state in the background without disposing (commit is unproven) and
            // without touching the dialog stack.
            void sync.bootstrap({ fatal: false }).catch(() => undefined)
            return
          }
          if (error instanceof DOMException && error.name === "AbortError") return
          toast.show({ message: "Could not complete organization selection", variant: "error" })
        }
      }}
    />
  )
}

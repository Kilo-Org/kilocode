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
import {
  DialogKiloOrganizationChallenge,
  isAmbiguousSwitchFailure,
  organizationSwitchError,
  startKiloOrganizationSwitch,
} from "./kilo-organization-switch.js"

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
      onSelect={async (option: { value: string | null }) => {
        const orgId = option.value
        const name = orgId ? (props.organizations.find((item) => item.id === orgId)?.name ?? orgId) : "Personal"
        const finish = async (canReplace: () => boolean) => {
          await sdk.client.instance.dispose()
          await sync.bootstrap({ fatal: false }).catch(() => undefined)
          if (!canReplace()) return
          dialog.replace(() => <props.DialogModel providerID={props.providerID} />)
        }
        try {
          const outcome = await startKiloOrganizationSwitch({
            client: sdk.client,
            organizationId: orgId,
            signal: cancel.signal,
          })
          if (outcome.status === "pending") {
            if (closed || cancel.signal.aborted) return
            dialog.replace(() => (
              <DialogKiloOrganizationChallenge
                challenge={outcome.challenge}
                title={`Authorize ${name}`}
                client={sdk.client}
                fallback="Failed to set organization"
                onCommitted={finish}
              />
            ))
            return
          }
          if (outcome.status === "failed") {
            const check = isAmbiguousSwitchFailure(outcome.error, outcome.httpStatus, cancel.signal.aborted)
            if (check.ambiguous) {
              void sync.bootstrap({ fatal: false }).catch(() => undefined)
              if (!closed) {
                toast.show({
                  variant: "warning",
                  message: check.pendingRevocation
                    ? "Organization change left previous grant revocation pending. Account state is refreshing."
                    : "Could not confirm whether the organization switch completed. Account state is refreshing.",
                })
                dialog.clear()
              }
              return
            }
            if (closed) void sync.bootstrap({ fatal: false }).catch(() => undefined)
            if (!closed)
              toast.show({
                message: organizationSwitchError(outcome.error, "Failed to set organization", outcome.httpStatus),
                variant: "error",
              })
            return
          }
          await finish(() => !closed)
        } catch (error) {
          if (closed || cancel.signal.aborted) {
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

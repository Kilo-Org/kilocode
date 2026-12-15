/**
 * Custom OAuth handler for Kilo Gateway
 *
 * Handles the device authorization flow and organization selection
 * before completing authentication.
 */

import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useDialog } from "@tui/ui/dialog"
import { useSync } from "@tui/context/sync"
import { useToast } from "@tui/ui/toast"
import { Link } from "@tui/ui/link"
import * as Clipboard from "@tui/clipboard"
import { DialogConfirm } from "@tui/ui/dialog-confirm"
import { DialogKiloOrganization } from "./dialog-kilo-organization.js"
import type { KiloClient, ProviderAuthAuthorization } from "@kilocode/sdk/v2"
import { isNotAvailableInThisMode } from "@/kilocode/cli/cmd/tui/component/managed-failure"

// These types are OpenCode-internal and imported at runtime
type UseTheme = any
type DialogModel = any

/**
 * The managed authorize reply names one exact attempt; the callback must carry it or the CLI refuses the attempt.
 */
export function managedCallbackInput(providerID: string, method: number, authorization: { attemptID?: string }) {
  return { providerID, method, attemptID: authorization.attemptID }
}

interface KiloAutoMethodProps {
  index: number
  providerID: string
  title: string
  authorization: ProviderAuthAuthorization
  useSDK: () => { readonly client: KiloClient }
  useTheme: () => UseTheme
  DialogModel: DialogModel
}

export function cancelKiloDeviceAuthorization(client: KiloClient, attemptID: string) {
  void client.provider.oauth.cancelKilo({ attemptID }, { signal: AbortSignal.timeout(5_000) }).catch(() => {})
}

export function KiloAutoMethod(props: KiloAutoMethodProps) {
  const { theme } = props.useTheme()
  const sdk = props.useSDK()
  const dialog = useDialog()
  const sync = useSync()
  const toast = useToast()
  const [status, setStatus] = createSignal<"waiting" | "fetching" | "error">("waiting")
  const attemptID = props.authorization.attemptID
  const managedCallback = attemptID ? new AbortController() : undefined
  let completed = false
  let held = false
  // The stack entry this sign-in owns. A late continuation may only clear or replace the dialog
  // while that exact entry is still on top; losing it (closed or replaced by the user) revokes
  // dialog ownership for good — an empty stack is never treated as owned.
  let mine: (typeof dialog.stack)[number] | undefined
  const owns = () => dialog.stack.at(-1) === mine

  onCleanup(() => {
    if (!attemptID || !managedCallback || completed || held) return
    managedCallback.abort()
    cancelKiloDeviceAuthorization(sdk.client, attemptID)
  })

  useKeyboard((evt: any) => {
    if (evt.name === "c" && !evt.ctrl && !evt.meta) {
      const code = props.authorization.instructions.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/)?.[0] ?? props.authorization.url
      Clipboard.write(code)
        .then(() => toast.show({ message: "Copied to clipboard", variant: "info" }))
        .catch(toast.error)
    }
  })

  onMount(async () => {
    mine = dialog.stack.at(-1)
    if (attemptID && managedCallback) {
      const result = await sdk.client.provider.oauth
        .callback({ providerID: props.providerID, method: props.index, attemptID }, { signal: managedCallback.signal })
        .catch(() => undefined)
      if (managedCallback.signal.aborted) return
      const data = result?.data
      const pending = typeof data === "object" && data?.confirmationRequired ? data : undefined
      completed = data === true || (typeof data === "object" && data != null && !data.confirmationRequired)
      if (pending) {
        // A reconnect holds an identity the CLI could not tie to a prior account: the user must
        // confirm the account it names before anything is published. The confirm dialog replaces
        // this one, so mark the handoff to keep cleanup from cancelling the held attempt.
        held = true
        const choice = await DialogConfirm.show(dialog, "Confirm Kilo account", `Sign in as ${pending.account.email}?`)
        if (choice !== true) {
          cancelKiloDeviceAuthorization(sdk.client, attemptID)
          toast.show({ variant: "info", message: "Kilo sign-in cancelled" })
          return
        }
        // The confirm dialog cleared itself on confirm. Hold a dedicated owned entry while the
        // CLI publishes, so closing or replacing it revokes dialog ownership for what follows.
        dialog.replace(() => (
          <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
            <text fg={theme.textMuted}>Confirming Kilo sign-in…</text>
          </box>
        ))
        mine = dialog.stack.at(-1)
        const conf = await sdk.client.provider.oauth.confirmKilo({ attemptID }).catch(() => undefined)
        completed = conf?.error === undefined && conf?.data?.confirmationRequired === false
        if (!completed) {
          // An unknown confirm outcome must not wedge the attempt: replaying the callback names
          // its terminal state. A grant the CLI already committed completes the sign-in; an
          // attempt that is still held (or whose state stays unknown) is cancelled exactly.
          const replay = await sdk.client.provider.oauth
            .callback({ providerID: props.providerID, method: props.index, attemptID })
            .catch(() => undefined)
          const settled = replay?.data
          completed =
            settled === true || (typeof settled === "object" && settled != null && !settled.confirmationRequired)
          if (!completed) {
            cancelKiloDeviceAuthorization(sdk.client, attemptID)
            toast.show({ variant: "error", message: "Kilo sign-in failed. Try /connect again." })
            if (owns()) dialog.clear()
            return
          }
        }
      }
      if (!completed) {
        const blocked = result?.error !== undefined && isNotAvailableInThisMode(result.error)
        toast.show(
          blocked
            ? {
                variant: "error",
                message: "Managed Kilo sign-in must run on the server host. Run `kilo account login` there.",
              }
            : { variant: "error", message: "Kilo sign-in failed. Try /connect again." },
        )
        if (owns()) dialog.clear()
        return
      }
      // A signed-out TUI cached the signed-out provider catalog. A nonfatal bootstrap rebases
      // providers and models on the new account. It must not exit the TUI, and it must not
      // dispose the instance: the callback already disposed it and that event resyncs the store.
      const refresh = () =>
        sync.bootstrap({ fatal: false }).catch((error) => {
          console.warn("Failed to refresh the Kilo catalog after sign-in:", error)
          // The account is signed in; only the picker is stale. Say so, and give the user the one
          // recovery step that reloads the provider/model catalog.
          toast.show({
            variant: "warning",
            message: "Signed in, but the model catalog did not refresh. Restart the TUI to load your models.",
          })
        })
      // The policy profile names the organizations this account can select; the plain profile omits them.
      const res = await sdk.client.kilo.profile({ scope: "policy" }).catch(() => undefined)
      const profile = res?.data?.profile
      const orgs = profile?.organizations ?? []
      const context = res?.data?.clientContext
      const blocked = context && context.status !== "available" ? context : undefined
      const accessBlocked =
        context?.status === "available" &&
        context.lockedOrganizationId !== null &&
        context.lockedOrganization.status === "access_blocked"
      const locked =
        orgs.length === 1 && profile?.hasPersonalAccount === false && res?.data?.currentOrgId === orgs.at(0)?.id
      if (profile && orgs.length > 0 && !locked && !blocked && !accessBlocked) {
        if (!owns()) {
          void refresh()
          return
        }
        await refresh()
        if (!owns()) return
        dialog.replace(() => (
          <DialogKiloOrganization
            organizations={orgs}
            userEmail={profile.email}
            providerID={props.providerID}
            hasPersonalAccount={profile.hasPersonalAccount !== false}
            useSDK={props.useSDK}
            useTheme={props.useTheme}
            DialogModel={props.DialogModel}
          />
        ))
        return
      }
      const note = blocked
        ? { variant: "error" as const, message: blocked.message }
        : accessBlocked
          ? { variant: "error" as const, message: "Access to your required organization is blocked." }
          : locked
            ? { variant: "success" as const, message: `Signed in to ${orgs.at(0)?.name}` }
            : !profile
              ? {
                  variant: "warning" as const,
                  message: "Signed in to Kilo. Could not load organization profile — run /profile to retry.",
                }
              : profile.hasPersonalAccount === false
                ? { variant: "error" as const, message: "Personal account access is disabled." }
                : profile.hasPersonalAccount === true
                  ? { variant: "success" as const, message: "Signed in to your Kilo personal account" }
                  : {
                      variant: "warning" as const,
                      message: "Signed in to Kilo. Could not load organization profile — run /profile to retry.",
                    }
      toast.show(note)
      if (!owns()) {
        await refresh()
        return
      }
      // Close this dialog before the refresh await. The user can open another dialog while the
      // refresh is pending, and a late clear must never close that one.
      dialog.clear()
      await refresh()
      return
    }

    try {
      // Step 1: Poll for OAuth completion
      const result = await sdk.client.provider.oauth.callback(
        managedCallbackInput(props.providerID, props.index, props.authorization),
      )

      if (result.error) {
        if (owns()) dialog.clear()
        return
      }

      setStatus("fetching")

      // Step 2: Fetch profile using the new server endpoint
      // This endpoint uses the stored auth credentials to fetch profile
      const profileResponse = await sdk.client.kilo.profile()

      if (profileResponse.error || !profileResponse.data) {
        // Couldn't fetch profile - fallback to personal account
        throw new Error("Failed to fetch profile")
      }

      const { profile } = profileResponse.data

      // Step 3: Check if user has organizations
      if (profile.organizations && profile.organizations.length > 0) {
        // Has organizations - show selection dialog
        // Bootstrap first to ensure sync is up to date
        await sdk.client.instance.dispose()
        await sync.bootstrap()
        if (!owns()) return

        dialog.replace(() => (
          <DialogKiloOrganization
            organizations={profile.organizations!}
            userEmail={profile.email}
            providerID={props.providerID}
            hasPersonalAccount={profile.hasPersonalAccount !== false}
            useSDK={props.useSDK}
            useTheme={props.useTheme}
            DialogModel={props.DialogModel}
          />
        ))
      } else {
        // No organizations - proceed with personal account
        await sdk.client.instance.dispose()
        await sync.bootstrap()
        if (!owns()) return
        dialog.replace(() => <props.DialogModel providerID={props.providerID} />)
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return

      // Error fetching profile - fallback to personal account
      console.warn("Failed to fetch Kilo profile, using personal account:", error)
      setStatus("error")

      toast.show({
        message: "Couldn't fetch organizations, using personal account",
        variant: "warning",
      })

      // Small delay to show the warning, then proceed
      await new Promise((resolve) => setTimeout(resolve, 1500))

      try {
        await sdk.client.instance.dispose()
        await sync.bootstrap()
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return
        console.warn("Failed to reset state during fallback:", e)
      }
      if (owns()) dialog.replace(() => <props.DialogModel providerID={props.providerID} />)
    }
  })

  return (
    <box paddingLeft={2} paddingRight={2} gap={1} paddingBottom={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          {props.title}
        </text>
        <text fg={theme.textMuted}>esc</text>
      </box>

      <box gap={1}>
        <Link href={props.authorization.url} fg={theme.primary} />
        <text fg={theme.textMuted}>{props.authorization.instructions}</text>
      </box>

      <Show when={status() === "waiting"}>
        <text fg={theme.textMuted}>Waiting for authorization...</text>
      </Show>

      <Show when={status() === "fetching"}>
        <text fg={theme.textMuted}>Fetching organizations...</text>
      </Show>

      <Show when={status() === "error"}>
        <text fg={theme.warning}>Using personal account</text>
      </Show>

      <text fg={theme.text}>
        c <span style={{ fg: theme.textMuted }}>copy</span>
      </text>
    </box>
  )
}

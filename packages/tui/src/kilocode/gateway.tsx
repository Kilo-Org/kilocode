// Kilo account choice in the TUI: the personal account or a team, as in v1. The `kilocode.gateway` Kilo
// plugin stores the choice and sends it as the team header.
import type { LocationRef, OpenCodeClient } from "@opencode/client"
import { Plugin } from "@opencode/plugin/tui"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { DialogIntegration } from "../component/dialog-integration"
import { useClient } from "../context/client"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { DialogConfirm } from "../ui/dialog-confirm"
import { DialogSelect } from "../ui/dialog-select"
import { Link } from "../ui/link"
import { useToast } from "../ui/toast"
import { errorMessage } from "../util/error"
import { isRecord } from "../util/record"
import { browserLayer } from "./browser"
import { caffeinateLayer } from "./caffeinate"
import { aboutCommand } from "./dialog-about"
import { indexingCommand } from "./components/dialog-indexing"
import { watchIndexingWarnings } from "./indexing-notifications"
import { privacyMode } from "./pii"
import { privacyLayer } from "./privacy"
import { sidebarIndexing } from "./plugins/sidebar-indexing"

type Profile = typeof KiloGatewayRpc.Definition.methods.profile.output.Type
type Balance = typeof KiloGatewayRpc.Definition.methods.balance.output.Type
type KiloPass = typeof KiloGatewayRpc.Definition.methods.kiloPass.output.Type
type Mode = (typeof KiloGatewayRpc.Definition.methods.modes.output.Type)[number]

const USAGE_URL = "https://app.kilo.ai/usage"

/** The account usage page: the team page for an organization, the personal page otherwise. */
export function usageDetailsUrl(organizationID: string | null | undefined) {
  if (!organizationID) return USAGE_URL
  return `https://app.kilo.ai/organizations/${organizationID}/usage-details`
}

/**
 * The Popular integrations of the connect dialog and their order. Same as v1 `PROVIDER_PRIORITY`, which replaced
 * the upstream map: Kilo first, and OpenCode Go and OpenCode Console in the alphabetical services list.
 */
export const KILO_INTEGRATION_PRIORITY: Record<string, number> = {
  kilo: -1,
  anthropic: 0,
  "github-copilot": 1,
  openai: 2,
  google: 3,
  "anaconda-desktop": 4,
}

/**
 * After a Kilo login, asks which account requests use. Same flow as v1 `KiloAutoMethod`: no picker
 * without teams, the first team preselected, and the personal account when the profile request fails.
 * Resolves `false` when the user closes the dialog.
 */
export function chooseKiloAccount(dialog: ReturnType<typeof useDialog>, location: LocationRef) {
  return new Promise<boolean>((resolve) => {
    dialog.replace(() => <DialogKiloAccount location={location} onDone={resolve} />, () => resolve(false))
  })
}

/**
 * `/connect` on a signed-in managed Kilo account: the managed sign-in refuses with `already_signed_in`, so the
 * connection continues with Select Account instead of a dead end. A pending legacy cleanup keeps its own Retry
 * dialog, and a failed status read keeps the original refusal.
 */
export function kiloSignedIn(api: OpenCodeClient, location: LocationRef) {
  return api
    .rpc(KiloGatewayRpc.Definition)
    .authStatus({}, { location: { directory: location.directory } })
    .then(
      (status) => status.uts?.state === "signed_in" && status.uts.cleanupPending !== true,
      () => false,
    )
}

// The Select Account choice: nothing in flight, one organization change in flight (Esc aborts it and keeps the
// picker), or a refused change the user can retry or replace with another account.
type Selection =
  | { state: "idle" }
  | { state: "switching"; name: string; abort: AbortController }
  | { state: "committing"; name: string }
  | { state: "error"; message: string }

// The managed mode publishes the selection before retiring the previous grant or reloading its catalog, so a
// post-commit refusal is a warning. Only that explicit payload proves the commit.
function committed(cause: unknown) {
  return isRecord(cause) && cause.type === "failed" && isRecord(cause.data) && cause.data.committed === true
}

function DialogKiloAccount(props: { location: LocationRef; onDone: (proceed: boolean) => void }) {
  const client = useClient()
  const data = useData()
  const dialog = useDialog()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const rpc = client.api.rpc(KiloGatewayRpc.Definition)
  const controller = new AbortController()
  const options = { location: { directory: props.location.directory }, signal: controller.signal }
  const [profile, setProfile] = createSignal<Profile>()
  const [loadError, setLoadError] = createSignal(false)
  // Fail closed: mask until privacyMode() resolves, matching pii.ts where a failed read counts as on.
  const [privacy, setPrivacy] = createSignal(true)
  const [selection, setSelection] = createSignal<Selection>({ state: "idle" })
  let disposed = false

  onCleanup(() => {
    disposed = true
    controller.abort()
  })

  // Esc while switching aborts only the change in flight; the picker stays, so the user can retry or pick another
  // account. A cancel can race a durable commit, so the picker reloads the current selection.
  const cancel = () => {
    const current = selection()
    if (current.state !== "switching") return
    current.abort.abort()
    setSelection({ state: "idle" })
    load()
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    enabled: selection().state === "switching" || selection().state === "committing",
    commands: [{ bind: "escape", title: "Cancel account switch", group: "Dialog", run: cancel }],
  }))

  // The live status below the accounts; a memo, so the footer keeps one element per state.
  const status = createMemo(() => {
    const current = selection()
    if (current.state === "switching")
      return (
        <box>
          <text fg={theme.text.base}>{`Authorizing ${current.name}…`}</text>
          <text fg={theme.text.muted}>Complete sign-in in your browser if prompted, or press Esc to cancel</text>
        </box>
      )
    if (current.state === "committing")
      return (
        <box>
          <text fg={theme.text.base}>{`Loading ${current.name}…`}</text>
        </box>
      )
    if (current.state === "error")
      return (
        <box>
          <text fg={theme.text.feedback.error.base}>{current.message}</text>
          <text fg={theme.text.muted}>Choose an account to try again.</text>
        </box>
      )
    return undefined
  })

  // The connection stops without a usable choice, so the picker must not stay in front of the user.
  const stop = () => {
    props.onDone(false)
    dialog.clear()
  }

  // An organization-only managed account has no Kilo provider or catalog before the selection, so the picker
  // refreshes both before the connection continues.
  const refresh = async () => {
    data.location.model.invalidate(props.location)
    data.location.provider.invalidate(props.location)
    const results = await Promise.allSettled([
      data.location.model.sync(props.location),
      data.location.provider.sync(props.location),
    ])
    if (!results.every((item) => item.status === "fulfilled")) return "sync"
    const providers = data.location.provider.list(props.location) ?? []
    if (!providers.some((provider) => provider.integrationID === "kilo" || provider.id === "kilo")) return "catalog"
    return "ok"
  }

  // A refused change keeps the picker: the reason shows in the dialog so the user can retry or choose another
  // account. An account that changed while the picker was open reloads the fresh profile and version instead of
  // retrying the same stale choice.
  const refuse = (cause: unknown) => {
    if (isRecord(cause) && isRecord(cause.data) && cause.data.reason === "account_mismatch") {
      setSelection({ state: "idle" })
      load()
      return
    }
    setSelection({ state: "error", message: errorMessage(cause) })
  }

  const select = async (organizationID: string | null, name: string) => {
    const shown = profile()
    const current = selection().state
    if (!shown || disposed || current === "switching" || current === "committing") return
    const abort = new AbortController()
    setSelection({ state: "switching", name, abort })
    const outcome = await rpc["organization.set"](
      { organizationID, ...(shown.accountVersion ? { accountVersion: shown.accountVersion } : {}) },
      { ...options, signal: AbortSignal.any([controller.signal, abort.signal]) },
    ).then(
      () => ({ ok: true as const }),
      (cause: unknown) => ({ ok: false as const, cause }),
    )
    // Closing the picker or Esc already settled this change.
    if (disposed || abort.signal.aborted) return
    if (!outcome.ok && !committed(outcome.cause)) return refuse(outcome.cause)
    if (!outcome.ok) toast.show({ variant: "warning", message: errorMessage(outcome.cause) })
    // The selection is durably committed on the server; disable Esc cancellation while reloading models.
    setSelection({ state: "committing", name })
    const state = await refresh()
    if (disposed) return
    if (state === "sync") {
      toast.show({ variant: "warning", message: "Organization selected, but failed to refresh models" })
      stop()
      return
    }
    if (state === "catalog") {
      toast.show({ variant: "warning", message: "Organization selected, but its Kilo model catalog is unavailable" })
      stop()
      return
    }
    props.onDone(true)
  }

  let loadGeneration = 0
  const load = () => {
    if (disposed) return
    const generation = ++loadGeneration
    // Clear the old choices while reloading, so Enter cannot submit a stale target and a late reply cannot
    // restore an older account list.
    setProfile(undefined)
    setLoadError(false)
    rpc.profile({}, options).then(
      (result) => {
        if (disposed || generation !== loadGeneration) return
        if (result.organizations.length > 0) return setProfile(result)
        if (result.hasPersonalAccount) {
          props.onDone(true)
          return
        }
        if (result.contextStatus === "credential_rejected") {
          toast.show({
            variant: "error",
            message: "Kilo rejected your sign-in. Log out and sign in again.",
          })
          stop()
          return
        }
        // A transient issuer outage is retryable; a policy conflict needs the user to resolve it elsewhere.
        if (result.contextStatus === "unavailable") {
          setLoadError(true)
          return
        }
        if (result.contextStatus === "conflict" || result.contextStatus === "locked_elsewhere") {
          toast.show({
            variant: "error",
            message:
              result.contextStatus === "conflict"
                ? "Your Kilo account is restricted by more than one organization; ask an administrator to resolve it."
                : "Your Kilo account is restricted to another organization's sign-in.",
          })
          stop()
          return
        }
        toast.show({
          variant: "error",
          message: "This Kilo sign-in has no selectable organization or personal account",
        })
        stop()
      },
      (cause: unknown) => {
        if (disposed || generation !== loadGeneration) return
        // A rejected credential needs a new sign-in, not a retry.
        if (isRecord(cause) && cause.type === "unauthorized") {
          toast.show({
            variant: "error",
            message: "Kilo rejected your sign-in. Log out and sign in again.",
          })
          stop()
          return
        }
        setLoadError(true)
      },
    )
  }

  onMount(() => {
    void privacyMode(client.api, props.location, controller.signal).then((on) => {
      if (!disposed) setPrivacy(on)
    })
    load()
  })

  // The root must be an element, not <Show>. A function root makes the dialog run this component again
  // whenever `profile` changes.
  return (
    <box>
      <Show
        when={!loadError()}
        fallback={
          <DialogConfirm
            title="Couldn't load Kilo accounts"
            message="Could not load your Kilo organizations. Retry to select an account or close and run /teams later."
            label={{ confirm: "Retry", cancel: "Close" }}
            closeOnConfirm={false}
            onConfirm={load}
            onCancel={() => props.onDone(false)}
          />
        }
      >
        <Show
          when={profile()}
          fallback={
            <box paddingLeft={2} paddingRight={2} paddingBottom={1}>
              <text fg={theme.text.muted}>Fetching organizations...</text>
            </box>
          }
        >
          {(profile) => (
            <DialogSelect
              title={privacy() ? "Select Account" : `Select Account (${profile().email})`}
              options={accountOptions(profile(), profile().organizationID)}
              current={profile().organizationID ?? profile().organizations[0]?.id ?? null}
              locked={selection().state === "switching" || selection().state === "committing"}
              footer={status()}
              onSelect={(option) => void select(option.value, option.title)}
            />
          )}
        </Show>
      </Show>
    </box>
  )
}

// Same options as v1 `getOrganizationOptions`. `current` marks the account that requests use now.
export function accountOptions(profile: Profile, current: string | null) {
  return [
    ...(profile.hasPersonalAccount
      ? [
          {
            title: "Personal Account",
            value: null,
            description: current === null ? "→ (current)" : undefined,
            category: "Accounts",
          },
        ]
      : []),
    ...profile.organizations.map((organization) => ({
      title: organization.name,
      value: organization.id as string | null,
      description:
        organization.id === current ? ["→ (current)", organization.role].filter(Boolean).join(" ") : organization.role,
      category: "Teams",
    })),
  ]
}

// `/teams`, as in v1: switch between the personal account and the teams of the signed-in account.
export default Plugin.define({
  id: "kilocode.teams",
  setup(context) {
    sidebarIndexing(context)
    context.ui.slot({
      append: "app",
      render() {
        context.keymap.layer(() => ({
          mode: "global",
          commands: [
            {
              id: "kilo.teams",
              title: "Teams",
              description: "Switch between Kilo Gateway teams",
              group: "Kilo",
              palette: true,
              slash: { name: "teams", aliases: ["team", "org", "orgs"] },
              run: () => teams(context),
            },
            {
              id: "kilo.profile",
              title: "Profile",
              description: "View your Kilo Gateway profile, balance, and Kilo Pass status",
              group: "Kilo",
              palette: true,
              slash: { name: "profile", aliases: ["me", "whoami", "kilo-account", "balance", "kilo-pass"] },
              run: () => accountStatus(context),
            },
            aboutCommand(context),
            indexingCommand(context),
          ],
        }))
        privacyLayer(context)
        caffeinateLayer(context)
        browserLayer(context)
        // Upstream's `location.reload` (`/reload`) is removed: the config watcher hot-reloads every location after a
        // save. The keymap reaches only the first command of an ID, so this shadow wins the ID with no slash entry,
        // palette entry or binding, and `dispatch("location.reload")` does nothing.
        context.keymap.layer(() => ({
          mode: "global",
          priority: 1,
          commands: [{ id: "location.reload", bind: false, run: () => undefined }],
        }))
        return null
      },
    })
    return watchIndexingWarnings(context)
  },
})

function profileErrorMessage(error: unknown, surface: "profile" | "teams") {
  if (typeof error === "object" && error !== null && "_tag" in error && error._tag === "ForbiddenError") {
    return "This Kilo server only allows account management from its own host. Sign in on that host with /connect or `kilo account login`."
  }
  if (typeof error === "object" && error !== null && "type" in error && error.type === "unauthorized") {
    return "Kilo did not accept your login. It may have expired or been revoked. Run /connect or `kilo account login` to sign in again."
  }
  return surface === "profile"
    ? "Could not load your Kilo profile. Kilo may be unreachable, try again later."
    : "Could not load your Kilo teams. Kilo may be unreachable, try again later."
}

export function DialogKiloLegacyCleanup(props: {
  location: LocationRef
  onFinished?: (active: () => boolean) => Promise<void>
}) {
  const client = useClient()
  const dialog = useDialog()
  const toast = useToast()
  const rpc = client.api.rpc(KiloGatewayRpc.Definition)
  let busy = false
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  return (
    <DialogConfirm
      title="Finish reconnecting to Kilo"
      message="You are signed in, but the old Kilo token could not be removed. Retry to finish reconnecting."
      label={{ confirm: "Retry", cancel: "Not now" }}
      closeOnConfirm={false}
      onConfirm={() => {
        if (busy || disposed) return
        busy = true
        void rpc["auth.retryLegacyCleanup"]({}, { location: { directory: props.location.directory } })
          .then(async (status) => {
            if (disposed) return
            if (status.uts?.state !== "signed_in" || status.uts.cleanupPending)
              throw new Error("Could not finish reconnecting to Kilo")
            if (props.onFinished) return props.onFinished(() => !disposed)
            toast.show({ variant: "success", message: "Reconnected to Kilo" })
            dialog.clear()
          })
          .catch(() => {
            if (!disposed)
              toast.show({ variant: "error", message: "Could not finish reconnecting to Kilo. Try again." })
          })
          .finally(() => {
            busy = false
          })
      }}
    />
  )
}

async function accountStatus(context: Plugin.Context) {
  const rpc = context.client.rpc(KiloGatewayRpc.Definition)
  const location = context.location ?? context.data.location.default()
  const options = { location: { directory: location.directory } }
  const [status, privacy] = await Promise.all([
    rpc.authStatus({}, options).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    privacyMode(context.client, location),
  ])
  if (!status.ok) {
    return context.ui.dialog.alert({
      title: "Error",
      message: profileErrorMessage(status.error, "profile"),
    })
  }
  if (status.value.uts?.state === "signed_in" && status.value.uts.cleanupPending) {
    return context.ui.dialog.show(() => <DialogKiloLegacyCleanup location={location} />)
  }
  if (!status.value.authenticated) {
    // D312: a stored legacy row is an existing account. Offer the guided Reconnect, which signs in to UTS and
    // removes the legacy row only after a verified publish.
    if (status.value.legacyAccount) {
      const reconnect = await context.ui.dialog.confirm({
        title: "Reconnect to Kilo",
        message: "Your Kilo sign-in uses an older token. Reconnect to Kilo to move it to your account.",
        label: { confirm: "Reconnect", cancel: "Not now" },
      })
      if (reconnect !== true) return
      return context.ui.dialog.show(() => <DialogIntegration integrationID="kilo" autoConnect reconnect />)
    }
    return context.ui.dialog.alert({
      title: "Kilo Gateway (Signed Out)",
      message: `Server: ${status.value.server}\nUse /connect to sign in to Kilo Gateway.`,
    })
  }
  // In privacy mode the profile loads only after the user agrees to show it.
  if (privacy) {
    const confirmed = await context.ui.dialog.confirm({
      title: "Privacy Mode Enabled",
      message:
        "Privacy mode is on. Revealing your profile will display your email, name, balance, and team on screen.",
    })
    if (confirmed !== true) return
  }
  const [profile, balance, pass, modes] = await Promise.all([
    rpc.profile({}, options).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    rpc.balance({}, options).catch(() => undefined),
    rpc.kiloPass({}, options).catch(() => null),
    rpc.modes({}, options).catch(() => []),
  ])
  if (!profile.ok) {
    return context.ui.dialog.alert({
      title: "Error",
      message: profileErrorMessage(profile.error, "profile"),
    })
  }
  return context.ui.dialog.show(() => (
    <DialogKiloProfile profile={profile.value} balance={balance} pass={pass} modes={modes} />
  ))
}

function DialogKiloProfile(props: {
  profile: Profile
  balance: Balance | undefined
  pass: KiloPass
  modes: readonly Mode[]
}) {
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const organization = props.profile.organizationID
    ? props.profile.organizations.find((item) => item.id === props.profile.organizationID)
    : undefined
  const team = organization
    ? organization.role
      ? `${organization.name} (${organization.role})`
      : organization.name
    : (props.profile.organizationName ?? props.profile.organizationID ?? "Personal")
  const balance = () => {
    if ((props.balance?.accountVersion ?? undefined) !== (props.profile.accountVersion ?? undefined)) return undefined
    const value = props.balance?.balance
    if (value == null) return undefined
    const label =
      props.balance?.scope === "personal" && props.profile.organizationID ? "Personal balance" : "Balance"
    return `${label}: $${value.toFixed(2)}`
  }
  const usage = () => usageDetailsUrl(props.profile.organizationID)

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [{ bind: "return", title: "Close profile", group: "Dialog", run: () => dialog.clear() }],
  }))

  return (
    <DialogLayout
      header={<DialogHeader title="Kilo Gateway Profile" />}
      footer={{ actions: { primary: [{ title: "ok", key: "enter", onTrigger: () => dialog.clear() }] } }}
    >
      <box>
        <Show when={props.profile.name}>{(name) => <text fg={theme.text.base}>Name: {name()}</text>}</Show>
        <Show when={props.profile.email}>{(email) => <text fg={theme.text.base}>Account: {email()}</text>}</Show>
        <text fg={theme.text.base}>Team: {team}</text>
        <Show when={balance()}>{(line) => <text fg={theme.text.base}>{line()}</text>}</Show>
        <Show when={props.pass}>
          {(pass) => (
            <text fg={theme.text.base}>
              {`Kilo Pass: $${pass().currentPeriodUsageUsd.toFixed(2)} / $${pass().currentPeriodBaseCreditsUsd.toFixed(2)} used`}
            </text>
          )}
        </Show>
        <Show when={props.modes.length > 0}>
          <text fg={theme.text.base}>Team Modes: {props.modes.map((mode) => mode.name).join(", ")}</text>
        </Show>
        <box flexDirection="row" marginTop={1}>
          <text fg={theme.text.muted}>Usage Details: </text>
          <Link href={usage()} fg={theme.text.action.primary.selected}>
            {usage()}
          </Link>
        </box>
      </box>
    </DialogLayout>
  )
}

async function teams(context: Plugin.Context) {
  const rpc = context.client.rpc(KiloGatewayRpc.Definition)
  const options = { location: { directory: (context.location ?? context.data.location.default()).directory } }
  const result = await rpc.profile({}, options).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (!result.ok)
    return context.ui.dialog.alert({
      title: "Error",
      message: profileErrorMessage(result.error, "teams"),
    })
  const profile = result.value
  if (profile.organizations.length === 0 && !(profile.hasPersonalAccount && profile.organizationID !== null))
    return context.ui.dialog.alert({
      title: "No Teams Available",
      message: "You're not a member of any teams.\nVisit https://app.kilo.ai to create or join a team.",
    })
  const choice = await context.ui.dialog.select({
    title: "Select Team",
    options: accountOptions(profile, profile.organizationID),
    current: profile.organizationID,
  })
  if (choice === undefined) return
  const switched = await rpc["organization.set"]({ organizationID: choice }, options).then(
    () => true,
    () => false,
  )
  if (!switched) return context.ui.toast.show({ variant: "error", message: "Failed to switch team" })
  const name = choice ? profile.organizations.find((organization) => organization.id === choice)?.name : "Personal"
  context.ui.toast.show({ variant: "success", message: `Switched to: ${name}` })
}

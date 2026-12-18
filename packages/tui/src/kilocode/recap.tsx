// Session recap card in `session.composer.top`: reports `kilocode.recap.seen` while a session is on screen and calls
// `kilocode.recap.check` when returning to it, and stays in sync via `rpc.kilocode.recap.updated`. The server decides
// whether the session was out of sight long enough for a recap.
import { dict } from "@kilocode/kilo-i18n/en"
import type { Plugin } from "@opencode/plugin/tui"
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { usePromptRef } from "../context/prompt"
import { useTheme } from "../context/theme"
import { SplitBorder } from "../ui/border"

type State = KiloRecapRpc.State
type Location = { location: { directory: string } } | undefined

const DUMMY_SESSION = "dummy"
// Terminals without focus reporting cannot tell an idle prompt from a focused one, so only a long typing gap counts
// as a possible return. Shorter gaps are ordinary typing and must not send a check per keystroke.
const KEYPRESS_AWAY_MS = 30_000
// How often an on-screen session refreshes its last-seen time; well below the away threshold.
export const SEEN_INTERVAL_MS = 60_000

function visible(state: State | null | undefined): State | undefined {
  if (!state || state.status === "dismissed") return undefined
  return state
}

/**
 * Per-session recap store with token guards so stale reads cannot overwrite newer SSE updates or dismissals.
 * An automatic recap belongs to one return: it is only taken from a check (or updates to one already shown), and
 * leaving the session forgets it, so reopening a session does not bring back an old recap.
 */
export function createRecapStore(input: {
  stored: (sessionID: string) => string | undefined
  get: (sessionID: string, location: Location) => Promise<State | null>
  check: (sessionID: string, location: Location) => Promise<State | null>
  dismiss: (sessionID: string, location: Location) => Promise<unknown>
}) {
  const [items, setItems] = createSignal<ReadonlyMap<string, State>>(new Map())
  const versions = new Map<string, number>()
  // One ticket per running check, so a check that settles after `forget` cannot clear a newer check's marker.
  const checking = new Map<string, Set<number>>()
  let tickets = 0

  const location = (sessionID: string): Location => {
    const directory = input.stored(sessionID)
    return directory ? { location: { directory } } : undefined
  }

  const version = (sessionID: string) => versions.get(sessionID) ?? 0

  // `adopt` lets an automatic recap appear where none is shown; otherwise it can only update one already shown.
  const apply = (sessionID: string, state: State | null | undefined, adopt: boolean) => {
    const next = visible(state)
    if (next?.source === "auto" && !adopt && !items().has(sessionID)) return
    setItems((current) => {
      const existing = current.get(sessionID)
      if (!next && !existing) return current
      const updated = new Map(current)
      if (next) updated.set(sessionID, next)
      else updated.delete(sessionID)
      return updated
    })
  }

  const set = (sessionID: string, state: State | null | undefined) => {
    versions.set(sessionID, version(sessionID) + 1)
    apply(sessionID, state, checking.has(sessionID))
  }

  const load = (sessionID: string) => {
    const start = version(sessionID)
    return input.get(sessionID, location(sessionID)).then(
      (state) => {
        if (version(sessionID) === start) apply(sessionID, state, false)
      },
      () => undefined,
    )
  }

  const check = (sessionID: string) => {
    const start = version(sessionID)
    const running: Set<number> = checking.get(sessionID) ?? new Set()
    const ticket = ++tickets
    running.add(ticket)
    checking.set(sessionID, running)
    return input
      .check(sessionID, location(sessionID))
      .then(
        (state) => {
          if (state && version(sessionID) === start) apply(sessionID, state, true)
        },
        () => undefined,
      )
      .finally(() => {
        running.delete(ticket)
        if (running.size === 0 && checking.get(sessionID) === running) checking.delete(sessionID)
      })
  }

  const dismiss = (sessionID: string) => {
    set(sessionID, null)
    return input.dismiss(sessionID, location(sessionID)).catch(() => undefined)
  }

  // Invalidate the session's checks too, so a generation that finishes after the user left cannot appear.
  const forget = (sessionID: string) => {
    if (items().get(sessionID)?.source === "manual") return
    checking.delete(sessionID)
    set(sessionID, null)
  }

  return {
    get: (sessionID: string) => items().get(sessionID),
    set,
    load,
    check,
    dismiss,
    forget,
  }
}

/**
 * Reports when the user returns to a session, leaves it, and is still looking at it. Terminal focus reporting
 * (DECSET 1004) decides whether the session is on screen; without it, keypresses stand in for presence.
 */
export function createPresenceTracker(input: {
  now?: () => number
  onReturn: (sessionID: string) => void
  onLeave: (sessionID: string) => void
  onSeen: (sessionID: string) => void
}) {
  const now = input.now ?? Date.now
  let focusSupported = false
  let focused = true
  let lastActivityAt = now()
  let lastSeenAt = now()
  let activeSession: string | undefined

  return {
    setSession(next: string | undefined) {
      if (activeSession === next) return
      if (activeSession) input.onLeave(activeSession)
      activeSession = next
      lastActivityAt = now()
      lastSeenAt = lastActivityAt
      if (next) input.onReturn(next)
    },
    onBlur() {
      focusSupported = true
      if (!focused) return
      focused = false
      if (activeSession) input.onSeen(activeSession)
    },
    onFocus() {
      focusSupported = true
      if (focused) return
      focused = true
      lastActivityAt = now()
      lastSeenAt = lastActivityAt
      if (activeSession) input.onReturn(activeSession)
    },
    onKeypress() {
      const current = now()
      const elapsed = current - lastActivityAt
      lastActivityAt = current
      if (focusSupported || !activeSession) return
      if (elapsed >= KEYPRESS_AWAY_MS) {
        lastSeenAt = current
        input.onReturn(activeSession)
        return
      }
      if (current - lastSeenAt < SEEN_INTERVAL_MS) return
      lastSeenAt = current
      input.onSeen(activeSession)
    },
    /** Called every SEEN_INTERVAL_MS; refreshes last-seen while a focus-reporting terminal shows the session. */
    tick() {
      if (!focusSupported || !focused || !activeSession) return
      lastSeenAt = now()
      input.onSeen(activeSession)
    },
  }
}

export function recap(context: Plugin.Context) {
  const rpc = context.client.rpc(KiloRecapRpc.Definition)
  const store = createRecapStore({
    stored: (sessionID) => context.data.session.get(sessionID)?.location.directory,
    get: (sessionID, location) => rpc.get({ sessionID }, location),
    check: (sessionID, location) => rpc.check({ sessionID }, location),
    dismiss: (sessionID, location) => rpc.dismiss({ sessionID }, location),
  })
  const seen = (sessionID: string) => {
    const directory = context.data.session.get(sessionID)?.location.directory
    void rpc.seen({ sessionID }, directory ? { location: { directory } } : undefined).catch(() => undefined)
  }

  let composerEmpty: (() => boolean) | undefined

  const activeSession = () => {
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID === DUMMY_SESSION) return undefined
    return route.sessionID
  }

  const tracker = createPresenceTracker({
    onReturn: (sessionID) => {
      // A check also marks the session seen, so a skipped check must still report it.
      if (!composerEmpty?.()) {
        seen(sessionID)
        return
      }
      void store.check(sessionID)
    },
    onLeave: (sessionID) => {
      seen(sessionID)
      store.forget(sessionID)
    },
    onSeen: seen,
  })

  const onBlur = () => tracker.onBlur()
  const onFocus = () => tracker.onFocus()
  const onKeypress = () => tracker.onKeypress()
  const heartbeat = setInterval(() => tracker.tick(), SEEN_INTERVAL_MS)

  context.renderer.on("blur", onBlur)
  context.renderer.on("focus", onFocus)
  context.renderer.keyInput.on("keypress", onKeypress)

  const offEvent = rpc.events.on("updated", (event) => {
    store.set(event.data.sessionID, event.data.recap)
  })
  const reload = () => {
    const id = activeSession()
    if (id) void store.load(id)
  }
  const offConnected = context.data.on("server.connected", reload)
  // The initial read can precede RPC registration on a cold Location.
  const offPlugins = context.data.on("plugin.updated", reload)
  // `get` follows the effective setting, so a config edit must show or hide the saved recap without a remount.
  const offConfig = context.data.on("config.updated", reload)

  context.ui.slot({
    append: "session.composer.top",
    render(props) {
      const promptRef = usePromptRef()
      const empty = () => promptRef.observe()?.current.text.trim() === ""
      const [mounted, setMounted] = createSignal(false)
      onMount(() => {
        const id = props.sessionID
        if (id === DUMMY_SESSION) return
        composerEmpty = empty
        // The sibling Prompt restores its stashed text in onMount, after this slot mounts.
        queueMicrotask(() => {
          if (composerEmpty !== empty || id !== activeSession()) return
          setMounted(true)
          void store.load(id)
          tracker.setSession(id)
        })
      })
      onCleanup(() => {
        if (composerEmpty !== empty) return
        composerEmpty = undefined
        tracker.setSession(undefined)
      })
      const card = () => {
        const state = store.get(props.sessionID)
        return state?.source === "auto" && !(mounted() && empty()) ? undefined : state
      }
      return (
        <Show when={card()}>
          {(state) => <RecapCard state={state()} onDismiss={() => void store.dismiss(props.sessionID)} />}
        </Show>
      )
    },
  })

  context.ui.slot({
    append: "app",
    render() {
      context.keymap.layer(() => ({
        mode: "global",
        commands: [
          {
            id: "kilo.recap.dismiss",
            title: `${dict["session.recap.dismiss"]} ${dict["session.recap.label"].toLowerCase()}`,
            group: "Session",
            palette: true,
            enabled: () => {
              const id = activeSession()
              return id !== undefined && store.get(id) !== undefined
            },
            run: () => {
              const id = activeSession()
              if (id) void store.dismiss(id)
            },
          },
        ],
      }))
      return null
    },
  })

  return () => {
    clearInterval(heartbeat)
    offEvent()
    offConnected()
    offPlugins()
    offConfig()
    context.renderer.off("blur", onBlur)
    context.renderer.off("focus", onFocus)
    context.renderer.keyInput.off("keypress", onKeypress)
  }
}

function RecapCard(props: { state: State; onDismiss: () => void }) {
  const theme = useTheme()
  const [hoverDismiss, setHoverDismiss] = createSignal(false)
  const body = () =>
    props.state.status === "generating" ? dict["session.recap.generating"] : (props.state.text ?? "")

  return (
    <box
      marginBottom={1}
      border={["left"]}
      borderColor={theme.border.base}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box
        width="100%"
        paddingTop={0}
        paddingBottom={0}
        paddingLeft={2}
        paddingRight={2}
        backgroundColor={theme.background.raised.base}
        flexDirection="row"
        gap={2}
      >
        <text fg={theme.text.muted} wrapMode="word" flexGrow={1} flexShrink={1} minWidth={0}>
          <span style={{ fg: theme.text.base }}>※ {dict["session.recap.label"]}: </span>
          {body()}
        </text>
        <box
          flexShrink={0}
          onMouseOver={() => setHoverDismiss(true)}
          onMouseOut={() => setHoverDismiss(false)}
          onMouseUp={props.onDismiss}
        >
          <text
            fg={hoverDismiss() ? theme.text.action.secondary.hovered : theme.text.action.secondary.base}
            wrapMode="none"
          >
            × {dict["session.recap.dismiss"]}
          </text>
        </box>
      </box>
    </box>
  )
}

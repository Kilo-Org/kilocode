// Session recap card in `session.composer.top`: triggers `kilocode.recap.check` when returning after focus blur,
// session tab switches, or idle time, and stays in sync via `rpc.kilocode.recap.updated`.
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
// as away. Shorter gaps are ordinary typing and must not send a check per keystroke.
const KEYPRESS_AWAY_MS = 30_000

function visible(state: State | null | undefined): State | undefined {
  if (!state || state.status === "dismissed") return undefined
  return state
}

/** Per-session recap store with token guards so stale reads cannot overwrite newer SSE updates or dismissals. */
export function createRecapStore(input: {
  stored: (sessionID: string) => string | undefined
  get: (sessionID: string, location: Location) => Promise<State | null>
  check: (sessionID: string, awayMs: number | undefined, location: Location) => Promise<State | null>
  dismiss: (sessionID: string, location: Location) => Promise<unknown>
}) {
  const [items, setItems] = createSignal<ReadonlyMap<string, State>>(new Map())
  const versions = new Map<string, number>()

  const location = (sessionID: string): Location => {
    const directory = input.stored(sessionID)
    return directory ? { location: { directory } } : undefined
  }

  const version = (sessionID: string) => versions.get(sessionID) ?? 0

  const apply = (sessionID: string, state: State | null | undefined) => {
    const next = visible(state)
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
    apply(sessionID, state)
  }

  const load = (sessionID: string) => {
    const start = version(sessionID)
    return input.get(sessionID, location(sessionID)).then(
      (state) => {
        if (version(sessionID) === start) apply(sessionID, state)
      },
      () => undefined,
    )
  }

  const check = (sessionID: string, awayMs?: number) => {
    const start = version(sessionID)
    return input.check(sessionID, awayMs, location(sessionID)).then(
      (state) => {
        if (state && version(sessionID) === start) apply(sessionID, state)
      },
      () => undefined,
    )
  }

  const dismiss = (sessionID: string) => {
    set(sessionID, null)
    return input.dismiss(sessionID, location(sessionID)).catch(() => undefined)
  }

  return {
    get: (sessionID: string) => items().get(sessionID),
    set,
    load,
    check,
    dismiss,
  }
}

/** Tracks terminal blur/focus, per-session tab away durations, and idle fallback when DECSET 1004 is unavailable. */
export function createAwayTracker(input: {
  now?: () => number
  onReturn: (sessionID: string, awayMs: number | undefined) => void
}) {
  const now = input.now ?? Date.now
  const hiddenAt = new Map<string, number>()
  let focusSupported = false
  let blurredAt: number | undefined
  let lastActivityAt = now()
  let activeSession: string | undefined

  return {
    setSession(next: string | undefined) {
      if (activeSession === next) return
      const previous = activeSession
      if (previous) hiddenAt.set(previous, now())
      activeSession = next
      if (!next) return
      const hidden = hiddenAt.get(next)
      hiddenAt.delete(next)
      const awayMs = hidden !== undefined ? Math.max(0, now() - hidden) : undefined
      input.onReturn(next, awayMs)
    },
    onBlur() {
      focusSupported = true
      if (blurredAt === undefined) blurredAt = now()
    },
    onFocus() {
      focusSupported = true
      const started = blurredAt
      blurredAt = undefined
      lastActivityAt = now()
      if (started === undefined || !activeSession) return
      input.onReturn(activeSession, Math.max(0, lastActivityAt - started))
    },
    onKeypress() {
      const current = now()
      const elapsed = Math.max(0, current - lastActivityAt)
      lastActivityAt = current
      if (!focusSupported && activeSession && elapsed >= KEYPRESS_AWAY_MS) {
        input.onReturn(activeSession, elapsed)
      }
    },
  }
}

export function recap(context: Plugin.Context) {
  const rpc = context.client.rpc(KiloRecapRpc.Definition)
  const store = createRecapStore({
    stored: (sessionID) => context.data.session.get(sessionID)?.location.directory,
    get: (sessionID, location) => rpc.get({ sessionID }, location),
    check: (sessionID, awayMs, location) =>
      rpc.check(awayMs === undefined ? { sessionID } : { sessionID, awayMs }, location),
    dismiss: (sessionID, location) => rpc.dismiss({ sessionID }, location),
  })

  let composerEmpty: (() => boolean) | undefined

  const activeSession = () => {
    const route = context.ui.router.current()
    if (route.type !== "session" || route.sessionID === DUMMY_SESSION) return undefined
    return route.sessionID
  }

  const tracker = createAwayTracker({
    onReturn: (sessionID, awayMs) => {
      if (!composerEmpty?.()) return
      void store.check(sessionID, awayMs)
    },
  })

  const onBlur = () => tracker.onBlur()
  const onFocus = () => tracker.onFocus()
  const onKeypress = () => tracker.onKeypress()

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

import { showsDollars, type SessionVisibility } from "@opencode-ai/core/kilocode/session-visibility"
import { createContext, createEffect, createSignal, onCleanup, useContext, type ParentProps } from "solid-js"
import { useEvent } from "../context/event"
import { useProject } from "../context/project"
import { useRoute } from "../context/route"
import { useSDK } from "../context/sdk"

const Context = createContext<(id: string | undefined) => boolean>(() => false)

export function useSessionDollars() {
  return useContext(Context)
}

export function SessionVisibilityProvider(props: ParentProps) {
  const sdk = useSDK()
  const event = useEvent()
  const project = useProject()
  const route = useRoute()
  const [result, setResult] = createSignal<{ id: string; workspace?: string; value?: SessionVisibility }>()

  createEffect(() => {
    const id = route.data.type === "session" ? route.data.sessionID : undefined
    const workspace = project.workspace.current()
    setResult(undefined)
    if (!id || id === "dummy") return

    let pending: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (invalidate: boolean) => {
      if (invalidate) setResult(undefined)
      if (timer) clearTimeout(timer)
      pending?.abort()
      const request = new AbortController()
      pending = request
      void sdk.client.session
        .visibility({ sessionID: id, workspace }, { signal: request.signal })
        .then(
          (response) => response.data,
          () => undefined,
        )
        .then((value) => {
          if (request.signal.aborted) return
          setResult({ id, workspace, value })
          const expiry = value?.status === "visible" ? value.expiresAt : undefined
          const now = Date.now()
          const wait = expiry !== undefined && expiry > now ? Math.min(30_000, expiry - now) : 30_000
          timer = setTimeout(() => refresh(expiry !== undefined && expiry <= Date.now()), wait)
        })
    }

    const off = [
      event.on("server.connected", () => refresh(true)),
      event.on("server.instance.disposed", () => refresh(true)),
      event.on("global.disposed", () => refresh(true)),
      event.onSync("session.created.1", () => refresh(true)),
      event.onSync("session.deleted.1", () => refresh(true)),
      event.on("session.status", (evt) => {
        if (evt.properties.status.type === "busy") refresh(true)
      }),
    ]
    refresh(false)
    onCleanup(() => {
      if (timer) clearTimeout(timer)
      pending?.abort()
      for (const stop of off) stop()
    })
  })

  return (
    <Context.Provider
      value={(id) => {
        const current = result()
        return (
          !!current &&
          current.id === id &&
          current.workspace === project.workspace.current() &&
          showsDollars(current.value)
        )
      }}
    >
      {props.children}
    </Context.Provider>
  )
}

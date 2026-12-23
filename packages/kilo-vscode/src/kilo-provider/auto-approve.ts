import type { AutoApproveController } from "../commands/toggle-auto-approve"
import { onAccountScopeChanged } from "./account-generation"

export type { AutoApproveController }

type Interceptor = (msg: Record<string, unknown>) => Promise<Record<string, unknown> | null>

export function createAutoApproveBridge(
  ctrl: AutoApproveController,
  post: (msg: unknown) => void,
  next?: Interceptor | null,
  route: (sessionID?: string) => string | null | undefined = () => undefined,
) {
  let session: string | undefined
  let revision = 0
  let disposed = false
  const send = async () => {
    if (disposed) return
    const id = ++revision
    const dir = route(session)
    const state = await ctrl.state(dir)
    if (id === revision && !disposed && dir === route(session))
      post({ type: "autoApproveState", sessionID: session, ...state })
  }
  const sub = ctrl.onChange(() => void send())
  const unsubscribe = onAccountScopeChanged(() => {
    post({ type: "autoApproveState", sessionID: session, active: false, blocked: "unavailable" })
    void send()
  })
  return {
    refresh: send,
    dispose: () => {
      disposed = true
      unsubscribe()
      sub.dispose()
    },
    async handle(msg: Record<string, unknown>) {
      if (msg.type === "toggleAutoApprove" || msg.type === "requestAutoApproveState") {
        session = typeof msg.sessionID === "string" ? msg.sessionID : undefined
        if (msg.type === "toggleAutoApprove") await ctrl.toggle(route(session))
        await send()
        return null
      }
      if (msg.type === "webviewReady") void send()
      return next ? next(msg) : msg
    },
  }
}

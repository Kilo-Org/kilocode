import { serveAccount, type PresenceSession } from "@/kilocode/account/serve"
import { AccountError, environment, EventsReauthorizationRequired, managedEventServiceBase } from "@/kilocode/account/uts"
import { EventServiceClient, WebSocketAuthError } from "@/kilocode/event-service/client"
import { GlobalBus } from "@/bus/global"
import { TuiEvent } from "@/server/tui-event"
import * as Log from "@opencode-ai/core/util/log"
import { Context, Effect, Layer } from "effect"
import type { Platform } from "./context"
import {
  attachedUnion,
  desiredContexts,
  expiredViewerIds,
  nextExpiryDeadline,
  reconcileContexts,
  validateSnapshot,
  visibleUnion,
  type ViewerSnapshot,
  type ViewerState,
} from "./policy"

const log = Log.create({ service: "kilo-viewers" })

const SIGN_IN = "Sign in to Kilo to share which sessions you are viewing: `kilo account login`."
const REAUTHORIZE = "To share which sessions you are viewing, run `kilo account logout` and then `kilo account login`."

type Account = { presenceSession: () => PresenceSession | undefined }

function refusal(error: unknown): string | undefined {
  if (error instanceof EventsReauthorizationRequired || (error instanceof AccountError && error.reason === "inactive"))
    return REAUTHORIZE
  if (error instanceof AccountError && error.reason === "revocation_pending")
    return "Kilo sign-out is pending. Run `kilo account logout` again."
  return undefined
}

function inferPlatform(): Platform | undefined {
  const p = process.env.KILO_PLATFORM
  if (p === "vscode") return "vscode"
  if (p === "cli") return "cli"
  if (p === undefined || p === "") return "cli"
  return undefined
}

function sameArr(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  for (const id of b) if (!set.has(id)) return false
  return true
}

export namespace KiloViewers {
  export interface Interface {
    readonly update: (snapshot: ViewerSnapshot) => Effect.Effect<void>
    readonly invalidateAuth: () => Effect.Effect<void>
  }

  export class Service extends Context.Service<Service, Interface>()("@kilocode/KiloViewers") {}

  export const layerWithAccount = (account: Account) => Layer.effect(
    Service,
    Effect.gen(function* () {
      const KiloSessions = (yield* Effect.promise(() => import("@/kilo-sessions/kilo-sessions"))).KiloSessions

      const platform = inferPlatform()
      const killSwitch = process.env.KILO_DISABLE_PRESENCE === "1"
      type Connection = { client: EventServiceClient; account: PresenceSession; base: string; detach: () => void }

      const s = {
        viewers: new Map<string, ViewerState>(),
        prevAttached: [] as string[],
        prevContexts: new Set<string>(),
        refused: undefined as PresenceSession | undefined,
        connection: undefined as Connection | undefined,
        timer: null as ReturnType<typeof setTimeout> | null,
      }

      function notify(message: string) {
        log.warn(message)
        GlobalBus.emit("event", {
          payload: { type: TuiEvent.ToastShow.type, properties: { message, variant: "warning", duration: 10_000 } },
        })
      }

      function disconnectClient() {
        const connection = s.connection
        if (!connection) return
        s.connection = undefined
        connection.detach()
        connection.client.disconnect()
        s.prevContexts.clear()
      }

      function rebuild() {
        log.warn("rebuilding presence connection")
        disconnectClient()
        apply(Date.now())
      }

      function onServerError(err: unknown) {
        const e = err as Record<string, unknown>
        const code = typeof e.code === "string" ? e.code : typeof e.error === "string" ? e.error : ""
        if (code === "too_many_contexts") rebuild()
      }

      function pruneExpired(now: number) {
        const expired = expiredViewerIds([...s.viewers.values()], now)
        for (const id of expired) s.viewers.delete(id)
      }

      function pushAttached() {
        const union = attachedUnion([...s.viewers.values()])
        if (!sameArr(union, s.prevAttached)) {
          s.prevAttached = union
          KiloSessions.setAttachedSessions(union)
        }
      }

      function reconcilePresence() {
        if (killSwitch || !platform || ![...s.viewers.values()].some((v) => v.active)) {
          disconnectClient()
          return
        }
        let base: string | undefined
        let session: PresenceSession | undefined
        try {
          base = managedEventServiceBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
          if (base) session = account.presenceSession()
        } catch {
          disconnectClient()
          return
        }
        if (s.connection && (s.connection.account !== session || s.connection.base !== base)) disconnectClient()
        if (!base || !session || s.refused === session) return
        const { ids, omitted } = visibleUnion([...s.viewers.values()])
        if (omitted > 0) log.warn("omitted visible session contexts", { omitted })
        const desired = desiredContexts(platform, true, ids)
        const existing = s.connection
        if (existing) {
          const { remove, add } = reconcileContexts(s.prevContexts, desired)
          if (remove.length) existing.client.unsubscribe(remove)
          if (add.length) existing.client.subscribe(add)
          s.prevContexts = desired
          return
        }
        connect(session, base, desired)
      }

      function connect(session: PresenceSession, base: string, desired: Set<string>) {
        const url = base.replace(/^http/, "ws")
        const retire = () => {
          if (s.connection?.client === client) disconnectClient()
        }
        const isCurrent = () => {
          if (s.connection?.client !== client) return false
          if (session.isCurrent()) return true
          retire()
          return false
        }
        const refuse = (message: string) => {
          if (!isCurrent()) return
          s.refused = session
          retire()
          notify(message)
        }
        const client: EventServiceClient = new EventServiceClient({
          url,
          isCurrent,
          async requestTicket(signal) {
            let response: Response | undefined
            try {
              response = await session.requestTicket(base, signal)
            } catch (error) {
              const message = refusal(error)
              if (message) refuse(message)
              throw error
            }
            if (response) return response
            refuse(SIGN_IN)
            throw new WebSocketAuthError()
          },
          onUnauthorized: () => refuse(REAUTHORIZE),
          onServerError,
        })
        session.signal.addEventListener("abort", retire, { once: true })
        s.connection = { client, account: session, base, detach: () => session.signal.removeEventListener("abort", retire) }
        client.subscribe([...desired])
        s.prevContexts = desired
        void client.connect()
      }

      function apply(now: number) {
        pruneExpired(now)
        pushAttached()
        reconcilePresence()
        rescheduleExpiry(now)
      }

      function rescheduleExpiry(now: number) {
        if (s.timer) {
          clearTimeout(s.timer)
          s.timer = null
        }
        const deadline = nextExpiryDeadline([...s.viewers.values()], now)
        if (deadline === undefined) return
        const delay = Math.max(deadline - now, 0)
        s.timer = setTimeout(() => {
          s.timer = null
          apply(Date.now())
        }, delay)
      }

      const update = Effect.fn("KiloViewers.update")(function* (snapshot: ViewerSnapshot) {
        const result = validateSnapshot(snapshot)
        if (!result.ok) {
          log.warn("rejected viewer snapshot", { error: result.error.kind })
          return
        }
        s.viewers.set(result.viewer.id, {
          id: result.viewer.id,
          active: result.viewer.active,
          attached: result.attached,
          visible: result.visible,
          lastSeen: Date.now(),
        })
        apply(Date.now())
      })

      const invalidateAuth = Effect.fn("KiloViewers.invalidateAuth")(function* () {
        apply(Date.now())
      })

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (s.timer) {
            clearTimeout(s.timer)
            s.timer = null
          }
          disconnectClient()
          s.viewers.clear()
          KiloSessions.setAttachedSessions([])
        }),
      )

      return Service.of({ update, invalidateAuth })
    }),
  )

  export const layer = layerWithAccount(serveAccount)
  export const defaultLayer = layer
}

import { serveAccount } from "@/kilocode/account/serve"
import { AccountError, EventsReauthorizationRequired } from "@/kilocode/account/uts"
import { EventServiceClient } from "@/kilocode/event-service/client"
import { GlobalBus } from "@/bus/global"
import { TuiEvent } from "@/server/tui-event"
import { KILO_EVENT_SERVICE_URL } from "@kilocode/kilo-gateway"
import * as Log from "@opencode-ai/core/util/log"
import { Context, Effect, Layer } from "effect"
import type { Platform } from "./context"
import {
  PRESENCE_SIGN_IN,
  readPresenceCredential,
  type PresenceCredentialState,
} from "./credential"
import {
  attachedUnion,
  desiredContexts,
  dedupe,
  expiredViewerIds,
  nextExpiryDeadline,
  reconcileContexts,
  validateSnapshot,
  visibleUnion,
  type ViewerSnapshot,
  type ViewerState,
} from "./policy"

const log = Log.create({ service: "kilo-viewers" })

/** A refused credential needs the user's next step, so it waits longer than a transient account failure. */
const REFUSAL_RETRY_MS = 60_000
const FAILURE_RETRY_MS = 5_000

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

  export const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const KiloSessions = (yield* Effect.promise(() => import("@/kilo-sessions/kilo-sessions"))).KiloSessions

      const platform = inferPlatform()
      const killSwitch = process.env.KILO_DISABLE_PRESENCE === "1"
      // KILO_EVENT_SERVICE_URL is a presence-specific override on top of the
      // gateway's EVENT_SERVICE_URL.
      const url = process.env.KILO_EVENT_SERVICE_URL || KILO_EVENT_SERVICE_URL

      const s = {
        viewers: new Map<string, ViewerState>(),
        prevAttached: [] as string[],
        prevContexts: new Set<string>(),
        identity: undefined as string | undefined,
        connectable: false,
        state: { kind: "signed_out" } as PresenceCredentialState,
        holdUntil: 0,
        notice: undefined as string | undefined,
        client: undefined as EventServiceClient | undefined,
        timer: null as ReturnType<typeof setTimeout> | null,
      }

      function notify(message: string) {
        if (s.notice === message) return
        s.notice = message
        log.warn(message)
        GlobalBus.emit("event", {
          payload: { type: TuiEvent.ToastShow.type, properties: { message, variant: "warning", duration: 10_000 } },
        })
      }

      /** Applies a credential read to the socket state: only a ready credential may connect or keep a socket. */
      function applyCredential(state: PresenceCredentialState) {
        s.state = state
        if (state.kind === "ready") {
          if (s.identity !== state.credential.owner) {
            disconnectClient()
            s.identity = state.credential.owner
          }
          s.connectable = true
          s.holdUntil = 0
          s.notice = undefined
          return
        }
        if (state.kind === "retry") {
          // Keep a connected socket: its own reconnect mints again with backoff.
          s.connectable = true
          s.holdUntil = Date.now() + FAILURE_RETRY_MS
          log.debug("presence credential unavailable; retrying", { error: state.message })
          return
        }
        s.connectable = false
        s.holdUntil = Date.now() + (state.kind === "refused" ? REFUSAL_RETRY_MS : FAILURE_RETRY_MS)
        notify(state.kind === "refused" ? state.message : PRESENCE_SIGN_IN)
      }

      /** The single credential read; callers may reuse the previous state for a short hold after a failure. */
      function loadCredential(): Promise<PresenceCredentialState> {
        if (Date.now() < s.holdUntil) return Promise.resolve(s.state)
        return readPresenceCredential(() => serveAccount.presenceCredential()).then((state) => {
          applyCredential(state)
          return state
        })
      }

      /** The ticket's bearer: minted per handshake, so a reconnect after token expiry always gets a fresh token. */
      async function token(): Promise<string> {
        const state = await readPresenceCredential(() => serveAccount.presenceCredential())
        if (state.kind === "ready" && state.credential.isCurrent()) return state.credential.token
        if (state.kind === "retry" || state.kind === "ready") {
          applyCredential({ kind: "retry", message: "The active Kilo account changed" })
          throw new AccountError("Kilo presence sign-in is temporarily unavailable", "unavailable")
        }
        applyCredential(state)
        disconnectClient()
        throw state.kind === "refused"
          ? new EventsReauthorizationRequired()
          : new AccountError("Kilo presence needs a signed-in account", "inactive")
      }

      function presenceEnabled(): boolean {
        return !killSwitch && !!url && !!platform && s.connectable
      }

      function disconnectClient() {
        if (s.client) {
          s.client.disconnect()
          s.client = undefined
        }
        s.prevContexts = new Set()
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
        if (!presenceEnabled()) {
          if (s.client) disconnectClient()
          return
        }
        const active = [...s.viewers.values()].some((v) => v.active)
        const { ids, omitted } = visibleUnion([...s.viewers.values()])
        if (omitted > 0) log.warn("omitted visible session contexts", { omitted })
        const desired = desiredContexts(platform as Platform, active, ids)
        if (!s.client) {
          // Don't hold an idle socket open: connect only once there is a context
          // to assert (inactive-only viewers keep attachment but publish nothing).
          if (desired.size === 0) return
          s.client = new EventServiceClient({
            url: url as string,
            getToken: token,
            onUnauthorized: () => {
              s.connectable = false
              s.holdUntil = Date.now() + REFUSAL_RETRY_MS
              notify("Kilo presence was refused. Run `kilo account logout` and then `kilo account login`.")
              return "stop"
            },
            onServerError,
          })
          s.client.subscribe([...desired])
          s.prevContexts = desired
          void s.client.connect().catch((err) => log.warn("presence connect failed", { error: String(err) }))
          return
        }
        if (desired.size === 0) {
          disconnectClient()
          return
        }
        const { remove, add } = reconcileContexts(s.prevContexts, desired)
        if (remove.length) s.client.unsubscribe(remove)
        if (add.length) s.client.subscribe(add)
        s.prevContexts = desired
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
        yield* Effect.promise(loadCredential)

        const result = validateSnapshot(snapshot)
        if (!result.ok) {
          log.warn("rejected viewer snapshot", { error: result.error.kind })
          return
        }
        s.viewers.set(result.viewer.id, {
          id: result.viewer.id,
          active: result.viewer.active,
          attached: dedupe(result.attached),
          visible: dedupe(result.visible),
          lastSeen: Date.now(),
        })
        apply(Date.now())
      })

      const invalidateAuth = Effect.fn("KiloViewers.invalidateAuth")(function* () {
        disconnectClient()
        s.identity = undefined
        s.connectable = false
        s.holdUntil = 0
        s.notice = undefined
        yield* Effect.promise(loadCredential)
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

  export const defaultLayer = layer
}

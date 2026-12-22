// Which side of the anonymous boundary a session belongs to.
//
// Core sends a session's history again without the user: for retries, after a restart, when background work reports
// back, or for a goal. No event separates those from a new prompt, so a session that ran under an account is never
// sent anonymously, by the user either. The record is durable and covers the forks and subagents of the session.
import type { Plugin } from "@opencode/plugin/effect/plugin"
import { KiloHeaders } from "@kilocode/gateway-core"
import { Session } from "@opencode/schema/session"
import { Effect, Option } from "effect"
import { ANONYMOUS, ORGANIZATION_SIGN_IN, executionFence } from "./anonymous"
import { ACCOUNT_CHANGED } from "./managed-helpers"

export const ACCOUNT_SESSION =
  "This session was used with a Kilo account. Sign in to Kilo to continue it, or start a new session to use Kilo without an account."

type Context = Pick<Parameters<Plugin["effect"]>[0], "session" | "storage" | "event">

export const sessionScope = Effect.fnUntraced(function* (ctx: Context) {
  const fence = yield* executionFence(ctx.event)
  const find = (id: string) => ctx.session.get({ sessionID: Session.ID.make(id) }).pipe(Effect.option)
  const origin = Effect.fnUntraced(function* (id: string) {
    let root = id
    let session = yield* find(id)
    while (Option.isSome(session)) {
      root = session.value.id
      const source = session.value.parentID ?? session.value.fork?.sessionID
      if (!source) return root
      session = yield* find(source)
    }
    return root
  })
  // Sessions from before this record existed could only use Kilo with an account.
  const usedAccount = (id: string) =>
    ctx.session.context({ sessionID: Session.ID.make(id) }).pipe(
      Effect.map((messages) =>
        messages.some(
          (message) =>
            message.type === "compaction" ||
            (message.type === "assistant" && message.model.providerID === "kilo" && message.tokens !== undefined),
        ),
      ),
      Effect.orElseSucceed(() => false),
    )

  /** Refuses a request prepared under one identity that must not be sent under the live one. */
  const admit = Effect.fnUntraced(function* (request: Request, prepared: string | undefined, identity: string) {
    const id = request.headers.get("x-opencode-session-id")
    if (identity === ANONYMOUS && request.headers.has(KiloHeaders.HEADER_ORGANIZATION))
      throw new Error(ORGANIZATION_SIGN_IN.remedy)
    if (id !== null) {
      const key = `scope/${yield* origin(id)}`
      const recorded = yield* ctx.storage.get(key)
      const scope = identity === ANONYMOUS ? ANONYMOUS : "account"
      if (scope === ANONYMOUS && (recorded === "account" || (recorded === undefined && (yield* usedAccount(id)))))
        throw new Error(ACCOUNT_SESSION)
      if (prepared === identity && recorded !== scope) yield* ctx.storage.set(key, scope)
    }
    if (prepared === undefined || !fence.holds(id, prepared, identity)) throw new Error(ACCOUNT_CHANGED)
  })
  return { admit }
})

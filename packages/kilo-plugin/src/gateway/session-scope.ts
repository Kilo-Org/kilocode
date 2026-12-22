// Which sessions may be sent without an account.
//
// Core sends a session's history again without the user: for retries, after a restart, when background work reports
// back, or for a goal. No event separates those from a new prompt, so a session that ran under an account is never
// sent anonymously, by the user either. The mark is durable, is never removed, and covers forks and subagents.
import type { Plugin } from "@opencode/plugin/effect/plugin"
import { KiloHeaders } from "@kilocode/gateway-core"
import { Session } from "@opencode/schema/session"
import { DateTime, Effect, Schema } from "effect"
import { ANONYMOUS, ORGANIZATION_PATH, ORGANIZATION_SIGN_IN, executionFence } from "./anonymous"
import { ACCOUNT_CHANGED } from "./managed-helpers"

export const ACCOUNT_SESSION =
  "This session may contain work from a Kilo account. Sign in to Kilo to continue it, or start a new session to use Kilo without an account."

type Context = Pick<Parameters<Plugin["effect"]>[0], "session" | "storage" | "event">

const notFound = Schema.is(Schema.Struct({ _tag: Schema.Literals(["Session.NotFoundError", "SessionNotFoundError"]) }))

const mark = (id: string) => `account/${id}`

export const sessionScope = Effect.fnUntraced(function* (ctx: Context) {
  const fence = yield* executionFence(ctx.event)
  // Marks are complete from this moment on. Kilo needed an account before it.
  const recorded = yield* ctx.storage.get("account-since")
  const since = typeof recorded === "number" ? recorded : Date.now()
  if (recorded === undefined) yield* ctx.storage.set("account-since", since)

  const find = (id: string) =>
    ctx.session
      .get({ sessionID: Session.ID.make(id) })
      .pipe(Effect.catch((error) => (notFound(error) ? Effect.succeed(undefined) : Effect.fail(error))))

  // History without marks: older than the marks, or imported, which leaves it older than its own session.
  const unmarkedUse = Effect.fnUntraced(function* (session: Session.Info) {
    const created = DateTime.toEpochMillis(session.time.created)
    const known = session.fork ? since : Math.max(since, created)
    const messages = (yield* ctx.session.context({ sessionID: session.id })).filter(
      (message) => DateTime.toEpochMillis(message.time.created) < known,
    )
    // A request that was cut off before its first output leaves only the prompt.
    const last = messages.findLast((message) => message.type === "user" || message.type === "assistant")
    if (last?.type === "user" && session.model?.providerID === "kilo") return true
    return messages.some((message) => {
      if (message.type === "assistant") return message.model.providerID === "kilo"
      // A summary hides which providers the messages before it used.
      return message.type === "compaction" && message.status === "completed"
    })
  })

  const usedAccount = Effect.fnUntraced(function* (id: string) {
    let next: string | undefined = id
    while (next !== undefined) {
      if (yield* ctx.storage.get(mark(next))) return true
      const session: Session.Info | undefined = yield* find(next)
      if (session && (yield* unmarkedUse(session))) return true
      next = session?.parentID ?? session?.fork?.sessionID
    }
    return false
  })

  // The source can be deleted later, so a fork carries its own mark.
  yield* ctx.session.hook("fork", (event) =>
    Effect.gen(function* () {
      if (yield* usedAccount(event.sessionID)) yield* ctx.storage.set(mark(event.sessionID), true)
    }).pipe(Effect.orDie),
  )

  const markAccount = Effect.fnUntraced(function* (id: string) {
    let next: string | undefined = id
    // A subagent's report returns to its parents, so they are marked with it.
    while (next !== undefined && !(yield* ctx.storage.get(mark(next)))) {
      yield* ctx.storage.set(mark(next), true)
      next = (yield* find(next))?.parentID
    }
  })

  /** Refuses a request prepared under one identity that must not be sent under the live one. */
  const admit = Effect.fnUntraced(function* (
    input: { readonly accountVersion?: string; readonly sessionID?: string },
    request: Request,
    identity: string,
  ) {
    const id = input.sessionID ?? request.headers.get("x-opencode-session-id")
    if (identity === ANONYMOUS) {
      // A model or variant can name an organization that the provider config does not.
      if (request.headers.has(KiloHeaders.HEADER_ORGANIZATION) || ORGANIZATION_PATH.test(new URL(request.url).pathname))
        throw new Error(ORGANIZATION_SIGN_IN.remedy)
      if (id !== null && (yield* usedAccount(id))) throw new Error(ACCOUNT_SESSION)
    }
    if (input.accountVersion === undefined || !fence.holds(id, input.accountVersion, identity))
      throw new Error(ACCOUNT_CHANGED)
    if (identity !== ANONYMOUS && id !== null) yield* markAccount(id)
    return input.accountVersion
  })
  return { admit }
})

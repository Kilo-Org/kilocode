// Which sessions may be sent without an account.
//
// An organization's session never leaves outside the organization: it is not sent anonymously after a sign-out, not
// even by a retry, a restart or finished background work, which core sends without the user. A personal session
// continues anonymously. A session with Kilo history of unknown scope, which is older than these records or imported,
// is not sent anonymously either. The records are durable, are never removed, and cover forks and subagents.
import type { Plugin } from "@opencode/plugin/effect/plugin"
import { KiloHeaders } from "@kilocode/gateway-core"
import { SessionStore } from "@opencode/core/session/store"
import { Session } from "@opencode/schema/session"
import { Effect, Option, Schema } from "effect"
import { ANONYMOUS, ORGANIZATION_PATH, ORGANIZATION_SIGN_IN, executionFence } from "./anonymous"
import { ACCOUNT_CHANGED } from "./managed-helpers"

export const ORGANIZATION_SESSION =
  "This session belongs to a Kilo organization. Sign in to continue it, or start a new session."
export const UNVERIFIED_SESSION =
  "The billing scope of this session could not be verified. Sign in to continue it, or start a new session to use Kilo anonymously."
export const IMAGE_SIGN_IN = "Sign in to Kilo to generate images."

type Context = Pick<Parameters<Plugin["effect"]>[0], "session" | "storage" | "event">

const notFound = Schema.is(Schema.Struct({ _tag: Schema.Literals(["Session.NotFoundError", "SessionNotFoundError"]) }))

const organizationKey = (id: string) => `organization/${id}`
const historyKey = (id: string) => `history/${id}`

export const sessionScope = Effect.fnUntraced(function* (ctx: Context) {
  const fence = yield* executionFence(ctx.event)
  const store = yield* Effect.serviceOption(SessionStore.Service)
  const find = (id: string) =>
    ctx.session
      .get({ sessionID: Session.ID.make(id) })
      .pipe(Effect.catch((error) => (notFound(error) ? Effect.succeed(undefined) : Effect.fail(error))))

  // Decided once, before the first recorded request: Kilo output that is already there came from elsewhere.
  const verified = Effect.fnUntraced(function* (session: Session.Info) {
    const recorded = yield* ctx.storage.get(historyKey(session.id))
    if (recorded !== undefined) return recorded === "verified"
    // The whole history: a compaction hides older messages from the session context.
    const messages = Option.isSome(store)
      ? yield* store.value.messages({ sessionID: session.id, type: "assistant", order: "asc" })
      : yield* ctx.session.context({ sessionID: session.id })
    const foreign = messages.some(
      (message) =>
        message.type === "assistant" && message.model.providerID === "kilo" && message.time.completed !== undefined,
    )
    yield* ctx.storage.set(historyKey(session.id), foreign ? "unverified" : "verified")
    return !foreign
  })

  const refusal = Effect.fnUntraced(function* (id: string) {
    let next: string | undefined = id
    let unverified = false
    while (next !== undefined) {
      // A deleted source keeps its record.
      if (yield* ctx.storage.get(organizationKey(next))) return ORGANIZATION_SESSION
      const session: Session.Info | undefined = yield* find(next)
      if (session && !(yield* verified(session))) unverified = true
      next = session?.parentID ?? session?.fork?.sessionID
    }
    return unverified ? UNVERIFIED_SESSION : undefined
  })

  // A fork copies the history of its source, so it takes over the records too.
  yield* ctx.session.hook("fork", (event) =>
    Effect.gen(function* () {
      const source = (yield* find(event.sessionID))?.fork?.sessionID
      if (!source) return
      const reason = yield* refusal(source)
      if (reason === ORGANIZATION_SESSION) yield* ctx.storage.set(organizationKey(event.sessionID), true)
      yield* ctx.storage.set(historyKey(event.sessionID), reason === undefined ? "verified" : "unverified")
    }).pipe(Effect.orDie),
  )

  const record = Effect.fnUntraced(function* (id: string, organizationID: string | null) {
    const session = yield* find(id)
    if (session) yield* verified(session)
    if (organizationID === null) return
    let next: string | undefined = id
    // A subagent's report returns to its parents, so they belong to the organization too.
    while (next !== undefined && !(yield* ctx.storage.get(organizationKey(next)))) {
      yield* ctx.storage.set(organizationKey(next), true)
      next = (yield* find(next))?.parentID
    }
  })

  /** Refuses a request prepared under one identity that must not be sent under the live one. */
  const admit = Effect.fnUntraced(function* (
    input: { readonly accountVersion?: string; readonly sessionID?: string; readonly media?: string },
    request: Request,
    live: { readonly identity: string; readonly organizationID: string | null },
  ) {
    const id = input.sessionID ?? request.headers.get("x-opencode-session-id")
    if (live.identity === ANONYMOUS) {
      // A model or variant can name an organization that the provider config does not.
      if (request.headers.has(KiloHeaders.HEADER_ORGANIZATION) || ORGANIZATION_PATH.test(new URL(request.url).pathname))
        throw new Error(ORGANIZATION_SIGN_IN.remedy)
      if (input.media !== undefined) throw new Error(IMAGE_SIGN_IN)
      const reason = id === null ? undefined : yield* refusal(id)
      if (reason) throw new Error(reason)
    }
    if (input.accountVersion === undefined || !fence.holds(id, input.accountVersion, live.identity))
      throw new Error(ACCOUNT_CHANGED)
    if (live.identity !== ANONYMOUS && id !== null) yield* record(id, live.organizationID)
    return input.accountVersion
  })
  return { admit }
})

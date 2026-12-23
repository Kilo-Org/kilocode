// Which sessions may be sent without an account.
//
// An organization's session never leaves outside the organization: it is not sent anonymously after a sign-out, not
// even by a retry, a restart or finished background work, which core sends without the user. A personal session
// continues anonymously. A session with history of unknown scope, which is older than these records or imported, is not
// sent anonymously either. The records are durable. A session, its forks and its subagents share one scope.
import type { Plugin } from "@opencode/plugin/effect/plugin"
import { KiloHeaders } from "@kilocode/gateway-core"
import { SessionStore } from "@opencode/core/session/store"
import { Session } from "@opencode/schema/session"
import { Effect, Option, Schema, Stream } from "effect"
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
const rootKey = (id: string) => `root/${id}`
const unresolvedKey = (id: string) => `unresolved/${id}`

export const sessionScope = Effect.fnUntraced(function* (
  ctx: Context,
  organization: Effect.Effect<string | null, unknown>,
) {
  const fence = yield* executionFence(ctx.event)
  const store = yield* Effect.serviceOption(SessionStore.Service)
  const find = (id: string) =>
    ctx.session
      .get({ sessionID: Session.ID.make(id) })
      .pipe(Effect.catch((error) => (notFound(error) ? Effect.succeed(undefined) : Effect.fail(error))))

  // The first session of a family. A fork stores it, because its source can be deleted.
  const rootOf = Effect.fnUntraced(function* (id: string) {
    let root = id
    while (true) {
      const stored = yield* ctx.storage.get(rootKey(root))
      if (typeof stored === "string") return stored
      const session: Session.Info | undefined = yield* find(root)
      const source = session?.parentID ?? session?.fork?.sessionID
      if (!source) return root
      root = source
    }
  })

  // Decided once, at the first prompt or request: output that is already there has an unknown scope.
  const verified = Effect.fnUntraced(function* (id: string) {
    const recorded = yield* ctx.storage.get(historyKey(id))
    if (recorded !== undefined) return recorded === "verified"
    // A generation can name a session that is not stored.
    if (!(yield* find(id))) return true
    const sessionID = Session.ID.make(id)
    // The whole history: a compaction hides older messages from the session context.
    const messages = Option.isSome(store)
      ? (yield* Effect.all([
          store.value.messages({ sessionID, type: "assistant", order: "asc" }),
          store.value.messages({ sessionID, type: "compaction", order: "asc" }),
          store.value.messages({ sessionID, type: "synthetic", order: "asc" }),
        ])).flat()
      : yield* ctx.session.context({ sessionID })
    const foreign = messages.some((message) => {
      if (message.type === "assistant") return message.time.completed !== undefined || message.content.length > 0
      // The report of a subagent, or a request that a restart cut off, is all that some sessions have.
      if (message.type === "synthetic")
        return message.metadata?.source === "subagent" || message.metadata?.notice === "restart"
      return message.type === "compaction" && message.status === "completed"
    })
    yield* ctx.storage.set(historyKey(id), foreign ? "unverified" : "verified")
    return !foreign
  })

  // A subagent works on content of its parents.
  const lineageVerified = Effect.fnUntraced(function* (id: string) {
    let next: string | undefined = id
    while (next !== undefined) {
      if (!(yield* verified(next))) return false
      next = (yield* find(next))?.parentID
    }
    return true
  })

  const refusal = Effect.fnUntraced(function* (id: string) {
    const root = yield* rootOf(id)
    if (yield* ctx.storage.get(organizationKey(root))) return ORGANIZATION_SESSION
    if (yield* ctx.storage.get(unresolvedKey(root))) return UNVERIFIED_SESSION
    if (!(yield* lineageVerified(id))) return UNVERIFIED_SESSION
  })

  // A fork copies the history of its source, so it takes over the decision about it too.
  yield* ctx.session.hook("fork", (event) =>
    Effect.gen(function* () {
      const source = (yield* find(event.sessionID))?.fork?.sessionID
      if (!source) return
      yield* ctx.storage.set(rootKey(event.sessionID), yield* rootOf(source))
      yield* ctx.storage.set(historyKey(event.sessionID), (yield* lineageVerified(source)) ? "verified" : "unverified")
    }).pipe(Effect.orDie),
  )

  // An import can bring a deleted session back with another history.
  yield* ctx.event.subscribe({ types: ["session.deleted"] }).pipe(
    Stream.runForEach((event) => ctx.storage.remove(historyKey(event.data.sessionID))),
    Effect.ignore,
    Effect.forkScoped({ startImmediately: true }),
  )

  const record = Effect.fnUntraced(function* (id: string, organizationID: string | null) {
    // Parents too, before the report of this session reaches them.
    yield* lineageVerified(id)
    if (organizationID !== null) yield* ctx.storage.set(organizationKey(yield* rootOf(id)), true)
  })

  // While the organization cannot be read, the session is not known to be free of it.
  const recordSelected = Effect.fnUntraced(function* (id: string) {
    const selected = yield* organization.pipe(Effect.timeout("1 second"), Effect.option)
    if (Option.isSome(selected)) return yield* record(id, selected.value)
    yield* ctx.storage.set(unresolvedKey(yield* rootOf(id)), true)
    yield* lineageVerified(id)
  })

  // When a prompt is accepted: its request can fail, wait or be cut off, and the account can change until then.
  yield* ctx.session.hook("prompt", (event) => recordSelected(event.sessionID).pipe(Effect.orDie))

  // Sessions with the user's own provider are recorded as well, so that they can switch to Kilo later.
  yield* ctx.session.hook("model.request", (event) =>
    event.model.providerID === "kilo" ? Effect.void : recordSelected(event.sessionID).pipe(Effect.orDie),
  )

  /** Refuses a request prepared under one identity that must not be sent under the current one. */
  const admit = Effect.fnUntraced(function* (
    input: { readonly accountVersion?: string; readonly sessionID?: string; readonly media?: string },
    request: Request,
    current: { readonly identity: string; readonly organizationID: string | null },
  ) {
    const id = input.sessionID ?? request.headers.get("x-opencode-session-id")
    if (current.identity === ANONYMOUS) {
      // A model or variant can name an organization that the provider config does not.
      if (request.headers.has(KiloHeaders.HEADER_ORGANIZATION) || ORGANIZATION_PATH.test(new URL(request.url).pathname))
        throw new Error(ORGANIZATION_SIGN_IN.remedy)
      if (input.media !== undefined) throw new Error(IMAGE_SIGN_IN)
      const reason = id === null ? undefined : yield* refusal(id)
      if (reason) throw new Error(reason)
    }
    if (input.accountVersion === undefined || !fence.holds(id, input.accountVersion, current.identity))
      throw new Error(ACCOUNT_CHANGED)
    if (current.identity !== ANONYMOUS && id !== null) {
      yield* record(id, current.organizationID)
      yield* ctx.storage.remove(unresolvedKey(yield* rootOf(id)))
    }
    return input.accountVersion
  })
  return { admit }
})

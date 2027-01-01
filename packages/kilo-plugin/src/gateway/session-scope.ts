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
type SessionOrganization = string | null | undefined
type SessionOrganizationReader = (sessionID: string) => Effect.Effect<SessionOrganization, unknown>

const notFound = Schema.is(Schema.Struct({ _tag: Schema.Literals(["Session.NotFoundError", "SessionNotFoundError"]) }))

const organizationKey = (id: string) => `organization/${id}`
const historyKey = (id: string) => `history/${id}`
const rootKey = (id: string) => `root/${id}`
const unresolvedKey = (id: string) => `unresolved/${id}`
const scopeKey = (id: string) => `scope/${id}`

const sessionOrganizationReaders = new Map<string, SessionOrganizationReader>()

/** Shares the actual-organization lookup of one Location's session scopes with other plugins in that Location. */
export function registerSessionOrganization(directory: string, reader: SessionOrganizationReader): () => void {
  sessionOrganizationReaders.set(directory, reader)
  return () => {
    if (sessionOrganizationReaders.get(directory) === reader) sessionOrganizationReaders.delete(directory)
  }
}

/** The verified actual organization of a session root: `null` for personal, `undefined` when unknown or mixed. */
export function readSessionOrganization(
  directory: string,
  sessionID: string,
): Effect.Effect<SessionOrganization, unknown> {
  const reader = sessionOrganizationReaders.get(directory)
  return reader ? reader(sessionID) : Effect.succeed(undefined)
}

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

  const hasHistory = Effect.fnUntraced(function* (id: string) {
    if (!(yield* find(id))) return false
    const sessionID = Session.ID.make(id)
    const messages = Option.isSome(store)
      ? yield* store.value.messages({ sessionID, order: "desc", limit: 1 })
      : yield* ctx.session.context({ sessionID })
    return messages.length > 0
  })

  // Actual organization of a session family: a recorded organization, `personal`, or unknown/mixed (`undefined`).
  const readScope = (root: string) =>
    Effect.gen(function* () {
      const stored = yield* ctx.storage.get(scopeKey(root))
      if (stored === "personal") return null
      if (typeof stored === "string" && stored !== "uncertain") return stored
      return undefined
    })

  const rememberScope = Effect.fnUntraced(function* (id: string, organizationID: string | null) {
    const root = yield* rootOf(id)
    const existing = yield* ctx.storage.get(scopeKey(root))
    const encoded = organizationID ?? "personal"
    if (typeof existing === "string") {
      if (existing === "uncertain" || existing === encoded) return
      yield* ctx.storage.set(scopeKey(root), "uncertain")
      return
    }
    if (existing !== undefined) {
      yield* ctx.storage.set(scopeKey(root), "uncertain")
      return
    }
    // An organization marker before these scope records can mean any organization; existing history has unknown scope.
    const legacyOrganization = yield* ctx.storage.get(organizationKey(root))
    const uncertain = legacyOrganization !== undefined || (yield* hasHistory(id))
    yield* ctx.storage.set(scopeKey(root), uncertain ? "uncertain" : encoded)
  })

  // A fork copies the history of its source, so it takes over the decision about it too.
  yield* ctx.session.hook("fork", (event) =>
    Effect.gen(function* () {
      const source = (yield* find(event.sessionID))?.fork?.sessionID
      if (!source) return
      const root = yield* rootOf(source)
      yield* ctx.storage.set(rootKey(event.sessionID), root)
      yield* ctx.storage.set(historyKey(event.sessionID), (yield* lineageVerified(source)) ? "verified" : "unverified")
      const scope = yield* ctx.storage.get(scopeKey(root))
      if (typeof scope !== "string") yield* ctx.storage.set(scopeKey(root), "uncertain")
    }).pipe(Effect.orDie),
  )

  // An import can bring a deleted session back with another history.
  yield* ctx.event.subscribe({ types: ["session.deleted"] }).pipe(
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        yield* ctx.storage.remove(historyKey(event.data.sessionID))
        const root = yield* rootOf(event.data.sessionID)
        if (root === event.data.sessionID) yield* ctx.storage.remove(scopeKey(root))
      }),
    ),
    Effect.ignore,
    Effect.forkScoped({ startImmediately: true }),
  )

  const record = Effect.fnUntraced(function* (id: string, organizationID: string | null) {
    // Parents too, before the report of this session reaches them.
    yield* lineageVerified(id)
    yield* rememberScope(id, organizationID)
    if (organizationID !== null) yield* ctx.storage.set(organizationKey(yield* rootOf(id)), true)
  })

  // A session whose organization could not be read stays unresolved: a later request proves nothing about that prompt.
  const recordSelected = Effect.fnUntraced(function* (id: string) {
    const selected = yield* organization.pipe(Effect.timeout("1 second"), Effect.option)
    if (Option.isSome(selected)) return yield* record(id, selected.value)
    const root = yield* rootOf(id)
    yield* ctx.storage.set(unresolvedKey(root), true)
    yield* ctx.storage.set(scopeKey(root), "uncertain")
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
    if (current.identity !== ANONYMOUS && id !== null) yield* record(id, current.organizationID)
    return input.accountVersion
  })
  const sessionOrganization: SessionOrganizationReader = (id) =>
    Effect.gen(function* () {
      return yield* readScope(yield* rootOf(id))
    })

  return { admit, organization: sessionOrganization }
})

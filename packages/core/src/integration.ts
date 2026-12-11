export * as Integration from "./integration.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Equal,
  Exit,
  Fiber,
  Layer,
  Queue,
  Schema,
  Scope,
  Stream,
  SynchronizedRef,
  Types,
} from "effect"
import { Integration } from "@opencode/schema/integration"
import { Credential } from "./credential.js"
import { State } from "./state.js"
import { Bus } from "./bus.js"
import { IntegrationConnection } from "./integration/connection.js"
import { AppProcess } from "@opencode/util/process"
import { ChildProcess } from "effect/process"
import { Form } from "./form.js"

export const ID = Integration.ID
export type ID = Integration.ID

export const MethodID = Integration.MethodID
export type MethodID = Integration.MethodID

export const AttemptID = Integration.AttemptID
export type AttemptID = typeof AttemptID.Type

export const OAuthMethod = Integration.OAuthMethod
export type OAuthMethod = Integration.OAuthMethod

export const CommandMethod = Integration.CommandMethod
export type CommandMethod = Integration.CommandMethod

export const KeyMethod = Integration.KeyMethod
export type KeyMethod = Integration.KeyMethod

export const ExternalMethod = Integration.ExternalMethod
export type ExternalMethod = Integration.ExternalMethod

export const EnvMethod = Integration.EnvMethod
export type EnvMethod = Integration.EnvMethod

export const Method = Integration.Method
export type Method = Integration.Method

export const Info = Integration.Info
export type Info = Integration.Info

export type OAuthAuthorization = {
  readonly url: string
  readonly instructions: string
  readonly expiresAt?: number
} & (
  | {
      readonly mode: "auto"
      readonly callback: Effect.Effect<OAuthResult, unknown> // kilocode_change(managed-account) - a managed method completes without a credential
      /** Hands `callback` the redirect URL a user pasted, for when the browser cannot reach this machine. */
      readonly submit?: (redirect: string) => Effect.Effect<void, unknown>
    }
  | {
      readonly mode: "code"
      readonly callback: (code: string) => Effect.Effect<OAuthResult, unknown> // kilocode_change(managed-account) - a managed method completes without a credential
    }
)

// kilocode_change start - managed-account: the plugin-owned connection and its credentialless completion
/**
 * What an authorization callback yields. A managed method returns a `ManagedCompletion` instead of token
 * material, so nothing credential-shaped ever reaches the credential store.
 */
export type OAuthResult = Credential.OAuth | ManagedCompletion
// kilocode_change end

export interface OAuthImplementation {
  readonly integrationID: ID
  readonly method: OAuthMethod
  // kilocode_change start - managed-account: explicit reconnect selection reaches only the method the host picked
  readonly authorize: (answer: Form.Answer, selection?: { reconnect: boolean }) => Effect.Effect<
    OAuthAuthorization,
    unknown,
    Scope.Scope
  >
  // kilocode_change end
  readonly refresh?: (credential: Credential.OAuth) => Effect.Effect<Credential.OAuth, unknown>
  /** Signs the credential out remotely before it is removed; a failure is logged and removal continues. */
  readonly revoke?: (credential: Credential.OAuth) => Effect.Effect<void, unknown>
  readonly label?: (credential: Credential.OAuth) => string | undefined
  // kilocode_change start - managed-account: opt-in marker for a plugin-owned connection
  /**
   * Opts the method into credentialless completion. A successful attempt stores no credential, and the plugin
   * exposes the signed-in account through its own RPC; core never resolves the managed state.
   */
  readonly managed?: true
  // kilocode_change end
}

export interface KeyImplementation {
  readonly integrationID: ID
  readonly method: KeyMethod
}

export interface ExternalImplementation {
  readonly integrationID: ID
  readonly method: ExternalMethod
}

export interface CommandImplementation {
  readonly integrationID: ID
  readonly method: CommandMethod
}

export interface EnvImplementation {
  readonly integrationID: ID
  readonly method: EnvMethod
}

export type Implementation =
  | OAuthImplementation
  | CommandImplementation
  | KeyImplementation
  | ExternalImplementation
  | EnvImplementation

export const Attempt = Integration.Attempt
export type Attempt = Integration.Attempt

export const AttemptStatus = Integration.AttemptStatus
export type AttemptStatus = typeof AttemptStatus.Type

export const CommandAttempt = Integration.CommandAttempt
export type CommandAttempt = Integration.CommandAttempt

export const CommandAttemptStatus = Integration.CommandAttemptStatus
export type CommandAttemptStatus = Integration.CommandAttemptStatus

export class CodeRequiredError extends Schema.TaggedError<CodeRequiredError>()("Integration.CodeRequired", {
  attemptID: AttemptID,
}) {}

export class AuthorizationError extends Schema.TaggedError<AuthorizationError>()("Integration.Authorization", {
  cause: Schema.Defect(),
}) {
  override get message() {
    const cause = this.cause
    if (cause instanceof Error && cause.message) return cause.message
    return "Authorization failed"
  }
}

export class AttemptNotFoundError extends Schema.TaggedError<AttemptNotFoundError>()("Integration.AttemptNotFound", {
  integrationID: ID,
  attemptID: AttemptID,
}) {}

// kilocode_change start - managed-account: typed, sanitized completion that never carries credential material
/**
 * Outcome of a credentialless attempt: a safe display name for the plugin-owned connection, or the typed
 * reason an authorization could not be completed. It never carries credential material.
 */
export type ManagedCompletion =
  | { readonly type: "active"; readonly displayName: string }
  | { readonly type: "failed"; readonly failure: ManagedFailure }
  // kilocode_change(managed-account) - a held reconnect the user must confirm before it becomes active
  | {
      readonly type: "confirm"
      readonly displayName: string
      readonly email: string
      readonly name?: string
      readonly confirm: () => Effect.Effect<ManagedCompletion, unknown>
    }

export const ManagedFailure = Integration.ManagedFailure
export type ManagedFailure = Integration.ManagedFailure
// kilocode_change end

export type Error = CodeRequiredError | AuthorizationError | AttemptNotFoundError

export { Event } from "@opencode/schema/integration"

export const Ref = Integration.Ref
export type Ref = Integration.Ref

type Entry = {
  ref: Types.DeepMutable<Ref>
  methods: Method[]
  implementations: Map<MethodID, OAuthImplementation>
}

type Data = {
  integrations: Map<ID, Entry>
}

export type Editor = {
  list: () => readonly Types.DeepMutable<Ref>[]
  get: (id: ID) => Types.DeepMutable<Ref> | undefined
  update: (id: ID, update: (integration: Types.DeepMutable<Ref>) => void) => void
  remove: (id: ID) => void
  method: {
    list: (integrationID: ID) => readonly Method[]
    update: (implementation: Implementation) => void
    remove: (integrationID: ID, method: Method) => void
  }
}

export interface Interface extends State.Transformable<Editor> {
  /** Revision of integration definitions; credential values remain owned by Credential. */
  readonly revision: () => number
  /** Registers a scoped transform over the integration registry. */
  /** Returns one integration with its methods and current connections. */
  readonly get: (id: ID) => Effect.Effect<Info | undefined>
  /** Returns all integrations with their methods and current connections. */
  readonly list: () => Effect.Effect<Info[]>
  /** Whether a registered method completes without a credential this process stores; the plugin owns that connection. */ // kilocode_change(managed-account) - generic boundary query
  readonly managed: (id: ID) => Effect.Effect<boolean> // kilocode_change(managed-account) - generic boundary query
  readonly managedIDs: Effect.Effect<readonly ID[]> // kilocode_change(managed-account)
  readonly connection: {
    /** Returns the active connection for one integration. */
    readonly active: (id: ID) => Effect.Effect<IntegrationConnection.Info | undefined>
    /** Resolves a connection into credential material or an external credential-source reference. */
    readonly resolve: (
      connection: IntegrationConnection.Info,
    ) => Effect.Effect<Credential.Value | undefined, AuthorizationError>
    /** Runs a key method and stores the resulting credential. */
    readonly key: (input: {
      /** Integration receiving the credential. */
      readonly integrationID: ID
      /** Secret entered by the user. */
      readonly key: string
      /** Values collected from the method's form fields. */
      readonly answer?: Form.Answer
      /** User-facing label for the stored credential. */
      readonly label?: string
    }) => Effect.Effect<void, AuthorizationError>
    /** Runs an external method and stores a reference configured by its form answers. */
    readonly external: (input: {
      /** Integration receiving the credential. */
      readonly integrationID: ID
      /** External method that defines the form and credential source. */
      readonly methodID: MethodID
      /** Values collected from the method's form fields. */
      readonly answer?: Form.Answer
      /** User-facing label for the stored credential. */
      readonly label?: string
    }) => Effect.Effect<void, AuthorizationError>
    /** Selects a stored credential as the active integration connection. */
    readonly activate: (credentialID: Credential.ID) => Effect.Effect<void>
    /** Updates a stored credential exposed as a connection. */
    readonly update: (
      credentialID: Credential.ID,
      updates: Partial<Pick<Credential.Info, "label">>,
    ) => Effect.Effect<void>
    /** Removes a stored credential connection. */
    readonly remove: (credentialID: Credential.ID) => Effect.Effect<void>
    /** Reports or clears a runtime problem with a connection; `get` and `list` project it onto the connection. */
    readonly status: (input: {
      readonly integrationID: ID
      readonly connection: IntegrationConnection.Info
      readonly status: IntegrationConnection.Status | undefined
    }) => Effect.Effect<void>
  }
  readonly oauth: {
    /** Starts a stateful OAuth attempt. */
    readonly connect: (input: {
      readonly integrationID: ID
      readonly methodID: MethodID
      readonly answer?: Form.Answer
      readonly label?: string
      readonly reconnect?: boolean // kilocode_change(managed-account) - explicit held-reconnect selection
    }) => Effect.Effect<Attempt, AuthorizationError>
    /** Returns the current state of an OAuth attempt. */
    readonly status: (input: {
      readonly integrationID: ID
      readonly attemptID: AttemptID
    }) => Effect.Effect<AttemptStatus, AttemptNotFoundError>
    /** Completes the attempt and stores its credential; a managed method stores no credential. */ // kilocode_change(managed-account) - managed attempts never persist
    readonly complete: (input: {
      readonly integrationID: ID
      readonly attemptID: AttemptID
      readonly code?: string
    }) => Effect.Effect<void, CodeRequiredError | AuthorizationError | AttemptNotFoundError>
    // kilocode_change start - managed-account: publishes only the held managed attempt
    /** Publishes the profile-verified grant of a held managed attempt; nothing else may confirm. */
    readonly confirm?: (input: {
      readonly integrationID: ID
      readonly attemptID: AttemptID
    }) => Effect.Effect<Integration.Confirmation, AuthorizationError | AttemptNotFoundError>
    // kilocode_change end
    /** Cancels an attempt and releases its resources. */
    // kilocode_change start - enforce local cancellation on the exact attempt, not the current registration
    readonly cancel: <Denied = never>(
      input: { readonly integrationID: ID; readonly attemptID: AttemptID },
      denyManaged?: Denied,
    ) => Effect.Effect<void, Denied>
    // kilocode_change end
  }
  readonly command: {
    readonly connect: (input: {
      readonly integrationID: ID
      readonly methodID: MethodID
      readonly label?: string
    }) => Effect.Effect<CommandAttempt, AuthorizationError>
    readonly status: (input: {
      readonly integrationID: ID
      readonly attemptID: AttemptID
    }) => Effect.Effect<CommandAttemptStatus, AttemptNotFoundError>
    readonly cancel: (input: { readonly integrationID: ID; readonly attemptID: AttemptID }) => Effect.Effect<void>
  }
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Integration") {}

const attemptLifetime = Duration.toMillis(Duration.minutes(10))
const terminalRetention = Duration.toMillis(Duration.minutes(1))
const scrubInterval = Duration.seconds(30)

type AttemptTime = { created: number; expires: number }
type PendingAttempt = {
  status: "pending"
  completing: boolean
  persisting: boolean
  authorization: OAuthAuthorization
  integrationID: ID
  methodID: MethodID
  managed: boolean // kilocode_change(managed-account) - settlement skips the credential store
  // kilocode_change start - managed-account: a credentialless attempt can hold its grant for confirmation
  confirmation?: {
    displayName: string
    email: string
    name?: string
    confirm: () => Effect.Effect<ManagedCompletion, unknown>
  }
  // kilocode_change end
  label?: string
  scope: Scope.Closeable
  time: AttemptTime
}
type TerminalAttempt = {
  status: "complete" | "failed" | "expired"
  integrationID: ID
  message?: string
  removeAt: number
  time: AttemptTime
}
type AttemptEntry = PendingAttempt | TerminalAttempt

type PendingCommandAttempt = {
  status: "pending"
  integrationID: ID
  label?: string
  message?: string
  persisting: boolean
  scope: Scope.Closeable
  time: AttemptTime
}
type CommandAttemptEntry = PendingCommandAttempt | TerminalAttempt

type AttemptRef<Pending> = SynchronizedRef.SynchronizedRef<Map<AttemptID, Pending | TerminalAttempt>>

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const bus = yield* Bus.Service
    const processes = yield* AppProcess.Service
    const scope = yield* Scope.Scope
    const attempts = SynchronizedRef.makeUnsafe(new Map<AttemptID, AttemptEntry>())
    const commandAttempts = SynchronizedRef.makeUnsafe(new Map<AttemptID, CommandAttemptEntry>())
    // Runtime-only: statuses describe the current process's view of a connection and are not persisted.
    const statuses = new Map<string, IntegrationConnection.Status>()
    const statusKey = (integrationID: ID, connection: IntegrationConnection.Info) =>
      `${integrationID}:${IntegrationConnection.key(connection)}`
    const state = State.create<Data, Editor>({
      name: "integration",
      initial: () => ({ integrations: new Map<ID, Entry>() }),
      editor: (editor) => {
        const ensure = (id: ID): Entry => {
          const current = editor.integrations.get(id) ?? {
            ref: { id, name: id },
            methods: [],
            implementations: new Map(),
          }
          if (!editor.integrations.has(id)) editor.integrations.set(id, current)
          return current
        }
        return {
          list: () => Array.from(editor.integrations.values(), (entry) => entry.ref),
          get: (id) => editor.integrations.get(id)?.ref,
          update: (id, update) => {
            const current = ensure(id)
            update(current.ref)
            current.ref.id = id
          },
          remove: (id) => editor.integrations.delete(id),
          method: {
            list: (integrationID) => editor.integrations.get(integrationID)?.methods ?? [],
            update: (implementation) => {
              const current = ensure(implementation.integrationID)
              const index = current.methods.findIndex((method) => sameMethod(method, implementation.method))
              if (index === -1) current.methods.push(implementation.method)
              else current.methods[index] = implementation.method
              if ("authorize" in implementation) {
                current.implementations.set(implementation.method.id, implementation)
              }
            },
            remove: (integrationID, method) => {
              const current = editor.integrations.get(integrationID)
              if (!current) return
              const index = current.methods.findIndex((candidate) => sameMethod(candidate, method))
              if (index !== -1) current.methods.splice(index, 1)
              if (method.type === "oauth") current.implementations.delete(method.id)
            },
          },
        }
      },
      notify: State.changes(
        (data) =>
          // kilocode_change start - managed-account: the notification projection carries no connection state
          Array.from(data.integrations.values(), (entry) => project(entry, [])).toSorted((a, b) =>
            a.name.localeCompare(b.name),
          ),
        // kilocode_change end
        () => bus.publish(Integration.Event.Updated, {}).pipe(Effect.asVoid),
      ),
    })

    const sorted = new WeakMap<Map<ID, Entry>, Entry[]>()
    const sortedEntries = () => {
      const integrations = state.get().integrations
      const cached = sorted.get(integrations)
      if (cached) return cached
      const entries = Array.from(integrations.values()).toSorted((a, b) => a.ref.name.localeCompare(b.ref.name))
      sorted.set(integrations, entries)
      return entries
    }

    const createCredential = Effect.fnUntraced(function* (input: Parameters<Credential.Interface["create"]>[0]) {
      if (input.label !== undefined) return yield* credentials.create(input)
      const name = state.get().integrations.get(input.integrationID)?.ref.name ?? input.integrationID
      const labels = new Set((yield* credentials.list(input.integrationID)).map((credential) => credential.label))
      const label =
        Array.from({ length: labels.size + 1 }, (_, index) => (index === 0 ? name : `${name} ${index + 1}`)).find(
          (candidate) => !labels.has(candidate),
        ) ?? name
      return yield* credentials.create({ ...input, label })
    })

    // kilocode_change start - managed-account: a managed integration owns its connection
    /** Whether any of an integration's OAuth methods opted into credentialless completion. */
    const managedIntegration = (entry: Entry | undefined) => {
      for (const implementation of entry?.implementations.values() ?? []) {
        if (implementation.managed) return true
      }
      return false
    }

    const managedIDs = (entries: Iterable<Entry>) => {
      const ids: ID[] = []
      for (const entry of entries) if (managedIntegration(entry)) ids.push(entry.ref.id)
      return ids
    }

    // A managed integration never exposes a stored credential or env connection: the plugin owns the connection.
    const resolveConnections = (
      entry: Entry | undefined,
      saved: readonly Credential.Info[],
    ): Effect.Effect<IntegrationConnection.Info[]> =>
      Effect.gen(function* () {
        if (managedIntegration(entry)) return []
        const credentials = saved
          .map((credential) => ({
            type: "credential" as const,
            id: credential.id,
            label: credential.label,
            method: credential.value.type,
          }))
          .toReversed()
        const env = (entry?.methods ?? [])
          .filter((method) => method.type === "env")
          .flatMap((method) => method.names.filter((name) => process.env[name]))
          .map((name) => ({ type: "env" as const, name }))
        return [...credentials, ...env]
      })
    // kilocode_change end

    const project = (entry: Entry, connections: IntegrationConnection.Info[]): Info =>
      Info.make({
        id: entry.ref.id,
        name: entry.ref.name,
        ...(entry.ref.metadata === undefined ? {} : { metadata: entry.ref.metadata }),
        methods: entry.methods,
        connections: connections.map((connection) => {
          const status = statuses.get(statusKey(entry.ref.id, connection))
          return status ? { ...connection, status } : connection
        }),
      })

    const authorize = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.mapError((cause) => new AuthorizationError({ cause })))

    const close = (attemptScope: Scope.Closeable) =>
      Scope.close(attemptScope, Exit.void).pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid)

    const message = (cause: Cause.Cause<unknown>) => {
      const error = Cause.squash(cause)
      return error instanceof Error ? error.message : String(error)
    }

    // Claims a pending attempt for settlement. A failed exit records the failure and closes the attempt.
    const claim = Effect.fnUntraced(function* <Pending extends PendingAttempt | PendingCommandAttempt>(
      ref: AttemptRef<Pending>,
      attemptID: AttemptID,
      exit: Exit.Exit<unknown, unknown>,
    ) {
      const now = yield* Clock.currentTimeMillis
      const attempt = yield* SynchronizedRef.modify(ref, (current) => {
        const match = current.get(attemptID)
        if (!match || match.status !== "pending" || match.persisting) return [undefined, current]
        const next: Pending | TerminalAttempt = Exit.isSuccess(exit)
          ? { ...match, persisting: true }
          : {
              status: "failed",
              integrationID: match.integrationID,
              message: message(exit.cause),
              time: match.time,
              removeAt: now + terminalRetention,
            }
        return [match, new Map(current).set(attemptID, next)]
      })
      if (attempt && Exit.isFailure(exit)) yield* close(attempt.scope)
      return attempt
    })

    const record = Effect.fnUntraced(function* <Pending extends PendingAttempt | PendingCommandAttempt>(
      ref: AttemptRef<Pending>,
      attemptID: AttemptID,
      attempt: Pending,
      persistence: Exit.Exit<void, unknown>,
    ) {
      const settledAt = yield* Clock.currentTimeMillis
      const terminal: TerminalAttempt = Exit.isSuccess(persistence)
        ? {
            status: "complete",
            integrationID: attempt.integrationID,
            time: attempt.time,
            removeAt: settledAt + terminalRetention,
          }
        : {
            status: "failed",
            integrationID: attempt.integrationID,
            message: message(persistence.cause),
            time: attempt.time,
            removeAt: settledAt + terminalRetention,
          }
      yield* SynchronizedRef.update(ref, (current) => new Map(current).set(attemptID, terminal))
    })

    // kilocode_change start - managed-account: settle a managed attempt without persisting a credential
    const isManagedCompletion = (value: OAuthResult): value is ManagedCompletion =>
      value.type === "active" || value.type === "failed" || value.type === "confirm"

    const settle = Effect.fnUntraced(function* (
      attemptID: AttemptID,
      exit: Exit.Exit<OAuthResult, unknown>,
      allowHold = true,
    ) {
      const pending = (yield* SynchronizedRef.get(attempts)).get(attemptID)
      const managed = pending?.status === "pending" && pending.managed
      if (allowHold && managed && Exit.isSuccess(exit)) {
        const value = exit.value
        if (value.type === "confirm") {
          yield* SynchronizedRef.update(attempts, (current) => {
            const match = current.get(attemptID)
            if (!match || match.status !== "pending" || !match.completing || match.confirmation) return current
            return new Map(current).set(attemptID, {
              ...match,
              completing: false,
              persisting: false,
              confirmation: {
                displayName: value.displayName,
                email: value.email,
                ...(value.name === undefined ? {} : { name: value.name }),
                confirm: value.confirm,
              },
            })
          })
          return
        }
      }
      // A managed attempt keeps its typed failure; any other cause is wrapped without echoing provider text.
      let settlement = exit
      if (managed && Exit.isFailure(exit)) {
        const failure = Cause.squash(exit.cause)
        const cause = failure instanceof AuthorizationError ? failure.cause : failure
        settlement = Exit.fail(cause instanceof ManagedFailure ? cause : new ManagedFailure({ cause: exit.cause }))
      }
      const attempt = yield* claim(attempts, attemptID, settlement)
      if (!attempt || Exit.isFailure(settlement)) return
      yield* Effect.gen(function* () {
        const value = settlement.value
        if (attempt.managed) {
          // kilocode_change(managed-account): the confirmation action cannot hold the same grant again
          if (value.type === "confirm") {
            const failure = new ManagedFailure({
              cause: new Error("The managed confirmation did not publish the account"),
            })
            yield* record(attempts, attemptID, attempt, Exit.fail(failure))
            return yield* Effect.fail(new AuthorizationError({ cause: failure }))
          }
          // A plugin that still returns token material completes with its own label; nothing is persisted.
          const completion: ManagedCompletion = isManagedCompletion(value)
            ? value
            : { type: "active", displayName: attempt.label ?? attempt.integrationID }
          if (completion.type === "failed") {
            yield* record(attempts, attemptID, attempt, Exit.fail(completion.failure))
            return yield* Effect.fail(new AuthorizationError({ cause: completion.failure }))
          }
          // Settled attempts cannot be cancelled, expired, or claimed again, and no credential is written.
          yield* record(attempts, attemptID, attempt, Exit.void)
          return
        }
        if (isManagedCompletion(value)) {
          const failure = new ManagedFailure({
            cause: new Error("A managed completion requires a managed method"),
          })
          yield* record(attempts, attemptID, attempt, Exit.fail(failure))
          return yield* Effect.fail(new AuthorizationError({ cause: failure }))
        }
        // kilocode_change end
        const persistence = yield* Effect.suspend(() => {
          const implementation = state
            .get()
            .integrations.get(attempt.integrationID)
            ?.implementations.get(attempt.methodID)
          return createCredential({
            integrationID: attempt.integrationID,
            label: attempt.label ?? implementation?.label?.(value), // kilocode_change
            value, // kilocode_change
          })
        }).pipe(Effect.asVoid, Effect.exit)
        // Persisting attempts cannot be cancelled, expired, or claimed again.
        yield* record(attempts, attemptID, attempt, persistence)
        yield* persistence
      }).pipe(Effect.ensuring(close(attempt.scope)))
    }, Effect.uninterruptible)
    // kilocode_change end

    const settleCommand = Effect.fnUntraced(function* (attemptID: AttemptID, exit: Exit.Exit<string, unknown>) {
      const attempt = yield* claim(commandAttempts, attemptID, exit)
      if (!attempt || Exit.isFailure(exit)) return
      const persistence = yield* createCredential({
        integrationID: attempt.integrationID,
        label: attempt.label,
        value: Credential.Key.make({ type: "key", key: exit.value }),
      }).pipe(Effect.asVoid, Effect.exit)
      yield* record(commandAttempts, attemptID, attempt, persistence)
      yield* close(attempt.scope)
    }, Effect.uninterruptible)

    const scrub = Effect.fnUntraced(function* <Pending extends PendingAttempt | PendingCommandAttempt>(
      ref: AttemptRef<Pending>,
      expire: (attemptID: AttemptID, attempt: Pending) => Effect.Effect<void>,
    ) {
      const now = yield* Clock.currentTimeMillis
      const expired = yield* SynchronizedRef.modify(ref, (current) => {
        const next = new Map(current)
        const closed: [AttemptID, Pending][] = []
        for (const [id, attempt] of current) {
          if (attempt.status === "pending" && !attempt.persisting && attempt.time.expires <= now) {
            if ("confirmation" in attempt && attempt.confirmation && attempt.completing) continue // kilocode_change - a claimed confirm stays pending until settlement
            closed.push([id, attempt])
            next.set(id, {
              status: "expired",
              integrationID: attempt.integrationID,
              time: attempt.time,
              removeAt: now + terminalRetention,
            })
            continue
          }
          if (attempt.status !== "pending" && attempt.removeAt <= now) next.delete(id)
        }
        return [closed, next]
      })
      yield* Effect.forEach(expired, ([id, attempt]) => expire(id, attempt), { discard: true })
    })

    const cancel = Effect.fnUntraced(function* <Pending extends PendingAttempt | PendingCommandAttempt, Denied = never>( // kilocode_change
      ref: AttemptRef<Pending>,
      input: { readonly integrationID: ID; readonly attemptID: AttemptID },
      before: Effect.Effect<void> = Effect.void,
      denyManaged?: Denied, // kilocode_change
    ) {
      // kilocode_change start - authorize and remove in the same attempt-map operation
      const attempt = yield* SynchronizedRef.modify<
        Map<AttemptID, Pending | TerminalAttempt>,
        Pending | { denied: Denied } | undefined
      >(ref, (current) => {
        const match = current.get(input.attemptID)
        if (!match || match.integrationID !== input.integrationID || match.status !== "pending" || match.persisting)
          return [undefined, current]
        if (denyManaged !== undefined && "managed" in match && match.managed) return [{ denied: denyManaged }, current]
        const next = new Map(current)
        next.delete(input.attemptID)
        return [match, next]
      })
      if (attempt && "denied" in attempt) return yield* Effect.fail(attempt.denied)
      // kilocode_change end
      if (!attempt) return
      yield* before
      yield* Scope.close(attempt.scope, Exit.void)
    })

    // Arm each scrubber timer only while its map has entries so idle Locations keep no timers pending.
    const startScrubber = Effect.fnUntraced(function* <Pending extends PendingAttempt | PendingCommandAttempt>(
      ref: AttemptRef<Pending>,
      expire: (attemptID: AttemptID, attempt: Pending) => Effect.Effect<void>,
    ) {
      const wake = yield* Queue.sliding<void>(1)
      yield* Effect.gen(function* () {
        while (true) {
          yield* Queue.clear(wake)
          if ((yield* SynchronizedRef.get(ref)).size === 0) {
            yield* Queue.take(wake)
            continue
          }
          yield* Effect.sleep(scrubInterval)
          yield* scrub(ref, expire)
        }
      }).pipe(Effect.forkIn(scope, { startImmediately: true }))
      return () => Queue.offerUnsafe(wake, undefined)
    })

    const wakeOAuth = yield* startScrubber(attempts, (attemptID, attempt) =>
      Effect.logInfo("integration oauth attempt closed", {
        integrationID: attempt.integrationID,
        attemptID,
        reason: "expired",
      }).pipe(Effect.andThen(close(attempt.scope))),
    )
    const wakeCommand = yield* startScrubber(commandAttempts, (_, attempt) => close(attempt.scope))

    const connectOAuth = Effect.fn("Integration.oauth.connect")(function* (input: {
      readonly integrationID: ID
      readonly methodID: MethodID
      readonly answer?: Form.Answer
      readonly label?: string
      readonly reconnect?: boolean // kilocode_change(managed-account) - explicit held-reconnect selection
    }) {
      const method = state.get().integrations.get(input.integrationID)?.implementations.get(input.methodID)
      // kilocode_change start - explicit reconnect must never fall through to ordinary OAuth
      if (input.reconnect === true && (input.integrationID !== "kilo" || !method?.managed))
        return yield* new AuthorizationError({
          cause: new ManagedFailure({ cause: "Reconnect is unavailable for this method" }),
        })
      // kilocode_change end
      if (!method) {
        return yield* Effect.die(new Error(`OAuth method not found: ${input.integrationID}/${input.methodID}`))
      }
      const answer = input.answer ?? {}
      const invalid = answerError(method.method.form, answer)
      if (invalid) return yield* new AuthorizationError({ cause: new Error(invalid) })
      const attemptScope = yield* Scope.fork(scope)
      // kilocode_change start - managed-account: pass the explicit reconnect selection to the method
      const authorization = yield* authorize(method.authorize(answer, { reconnect: input.reconnect === true })).pipe(
        // kilocode_change end
        Scope.provide(attemptScope),
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(attemptScope, exit) : Effect.void)),
      )
      const id = AttemptID.create()
      const created = yield* Clock.currentTimeMillis
      const time = { created, expires: authorization.expiresAt ?? created + attemptLifetime }
      yield* SynchronizedRef.update(attempts, (current) =>
        new Map(current).set(id, {
          status: "pending",
          completing: authorization.mode === "auto",
          persisting: false,
          authorization,
          integrationID: input.integrationID,
          methodID: input.methodID,
          managed: method.managed === true, // kilocode_change(managed-account) - remembers the credentialless settlement
          label: input.label,
          scope: attemptScope,
          time,
        }),
      )
      wakeOAuth()
      if (authorization.mode === "auto") {
        yield* authorization.callback.pipe(
          Effect.exit,
          Effect.flatMap((exit) => settle(id, exit)),
          Effect.forkIn(attemptScope, { startImmediately: true }),
        )
      }
      return new Attempt({
        attemptID: id,
        url: authorization.url,
        instructions: authorization.instructions,
        mode: authorization.mode,
        ...(authorization.mode === "auto" && authorization.submit ? { paste: true } : {}),
        time,
      })
    })

    const connectCommand = Effect.fn("Integration.command.connect")(function* (input: {
      readonly integrationID: ID
      readonly methodID: MethodID
      readonly label?: string
    }) {
      const method = state
        .get()
        .integrations.get(input.integrationID)
        ?.methods.find((method) => method.type === "command" && method.id === input.methodID)
      if (!method || method.type !== "command" || !method.command[0]) {
        return yield* Effect.die(new Error(`Command method not found: ${input.integrationID}/${input.methodID}`))
      }

      const attemptScope = yield* Scope.fork(scope)
      const attemptID = AttemptID.create()
      const created = yield* Clock.currentTimeMillis
      const time = { created, expires: created + attemptLifetime }
      yield* SynchronizedRef.update(commandAttempts, (current) =>
        new Map(current).set(attemptID, {
          status: "pending",
          integrationID: input.integrationID,
          label: input.label,
          persisting: false,
          scope: attemptScope,
          time,
        }),
      )
      wakeCommand()

      yield* Effect.gen(function* () {
        const handle = yield* processes.spawn(
          ChildProcess.make(method.command[0], method.command.slice(1), {
            extendEnv: true,
            stdin: "ignore",
          }),
        )
        const stdout = yield* AppProcess.collectStream(handle.stdout, undefined).pipe(Effect.forkScoped)
        yield* handle.stderr.pipe(
          Stream.decodeText,
          Stream.tap((chunk) =>
            SynchronizedRef.update(commandAttempts, (current) => {
              const attempt = current.get(attemptID)
              if (!attempt || attempt.status !== "pending") return current
              const message = (attempt.message ?? "") + chunk
              return new Map(current).set(attemptID, { ...attempt, message })
            }),
          ),
          Stream.runDrain,
        )
        const exitCode = yield* handle.exitCode
        if (exitCode !== 0) {
          const attempt = (yield* SynchronizedRef.get(commandAttempts)).get(attemptID)
          return yield* Effect.fail(new Error(attempt?.message?.trim() || `Authentication command exited ${exitCode}`))
        }
        const credential = (yield* Fiber.join(stdout)).buffer.toString("utf8").trim()
        if (!credential) return yield* Effect.fail(new Error("Authentication command returned no credential"))
        return credential
      }).pipe(
        Scope.provide(attemptScope),
        Effect.exit,
        Effect.flatMap((exit) => settleCommand(attemptID, exit)),
        Effect.forkIn(attemptScope, { startImmediately: true }),
      )

      return CommandAttempt.make({ attemptID, time })
    })

    return Service.of({
      transform: state.transform,
      reload: state.reload,
      revision: state.revision,
      get: Effect.fn("Integration.get")(function* (id) {
        const entry = state.get().integrations.get(id)
        if (!entry) return undefined
        // kilocode_change(managed-account) - a managed integration never reads the credential store; its plugin owns the connection
        const saved = managedIntegration(entry) ? [] : yield* credentials.list(id) // kilocode_change(managed-account) - no store read for a managed integration
        return project(entry, yield* resolveConnections(entry, saved)) // kilocode_change(managed-account) - managed state is resolved lazily
      }),
      list: Effect.fn("Integration.list")(function* () {
        // kilocode_change start - managed-account: managed entries never read the credential store
        const entries = sortedEntries()
        const managed = managedIDs(entries)
        // A catalog of only managed integrations never reads the credential store; otherwise the managed IDs are
        // excluded in the query, so a legacy value is never selected or decoded on the model-selection path.
        const saved =
          managed.length === entries.length
            ? new Map<ID, Credential.Info[]>()
            : Map.groupBy(yield* credentials.all(managed), (credential) => credential.integrationID)
        return yield* Effect.forEach(entries, (entry) =>
          Effect.map(resolveConnections(entry, saved.get(entry.ref.id) ?? []), (connections) =>
            project(entry, connections),
          ),
        )
        // kilocode_change end
      }),
      // kilocode_change start - managed-account: a managed integration's credentials stay in its plugin
      managed: Effect.fn("Integration.managed")((id) =>
        Effect.succeed(managedIntegration(state.get().integrations.get(id))),
      ),
      managedIDs: Effect.sync(() => managedIDs(state.get().integrations.values())),
      // kilocode_change end
      connection: {
        active: Effect.fn("Integration.connection.active")(function* (id) {
          const entry = state.get().integrations.get(id)
          const saved = managedIntegration(entry) ? [] : yield* credentials.list(id) // kilocode_change(managed-account) - no store read
          return (yield* resolveConnections(entry, saved))[0] // kilocode_change(managed-account) - the plugin's active state wins
        }),
        resolve: Effect.fn("Integration.connection.resolve")(function* (connection) {
          if (connection.type === "env") {
            // kilocode_change start - managed-account: env names only managed integrations declare are not selectable
            // An env name only managed integrations declare is never selectable.
            const owners = sortedEntries().filter((entry) =>
              entry.methods.some((method) => method.type === "env" && method.names.includes(connection.name)),
            )
            if (owners.length > 0 && owners.every((entry) => managedIntegration(entry))) return undefined
            // kilocode_change end
            const key = process.env[connection.name]
            return key ? Credential.Key.make({ type: "key", key }) : undefined
          }
          const credential = yield* credentials.get(connection.id)
          if (!credential) return undefined
          const entry = state.get().integrations.get(credential.integrationID) // kilocode_change(managed-account) - managed integrations refuse legacy credentials
          if (managedIntegration(entry)) return undefined // kilocode_change(managed-account) - legacy credentials stay unselectable
          if (credential.value.type !== "oauth") return credential.value
          const refresh = entry?.implementations.get(credential.value.methodID)?.refresh // kilocode_change(managed-account) - reuse the looked-up entry
          if (!refresh || !Credential.expiring(credential.value, yield* Clock.currentTimeMillis))
            return credential.value
          return yield* authorize(credentials.refresh(credential.id, { stale: Credential.expiring, refresh }))
        }),
        key: Effect.fn("Integration.connection.key")(function* (input) {
          const method = state
            .get()
            .integrations.get(input.integrationID)
            ?.methods.find((method) => method.type === "key")
          if (!method) return yield* Effect.die(new Error(`Key method not found: ${input.integrationID}`))
          const answer = input.answer ?? {}
          const invalid = answerError(method.form, answer, "Key")
          if (invalid) return yield* new AuthorizationError({ cause: new Error(invalid) })
          yield* createCredential({
            integrationID: input.integrationID,
            label: input.label,
            value: Credential.Key.make({
              type: "key",
              key: input.key,
              ...(Object.keys(answer).length > 0 ? { metadata: answer } : {}),
            }),
          })
        }),
        external: Effect.fn("Integration.connection.external")(function* (input) {
          const method = state
            .get()
            .integrations.get(input.integrationID)
            ?.methods.find((method) => method.type === "external" && method.id === input.methodID)
          if (method?.type !== "external")
            return yield* new AuthorizationError({ cause: new Error(`External method not found: ${input.methodID}`) })
          const answer = input.answer ?? {}
          const invalid = answerError(method.form, answer, "External")
          if (invalid) return yield* new AuthorizationError({ cause: new Error(invalid) })
          yield* createCredential({
            integrationID: input.integrationID,
            label: input.label,
            value: Credential.External.make({
              type: "external",
              methodID: method.id,
              ...(Object.keys(answer).length > 0 ? { metadata: answer } : {}),
            }),
          })
        }),
        // kilocode_change start - managed-account: a stored credential never becomes a managed integration's connection
        activate: Effect.fn("Integration.connection.activate")(function* (credentialID) {
          // A managed integration's plugin owns selection; a stored credential never becomes its connection.
          const credential = yield* credentials.get(credentialID)
          if (credential && managedIntegration(state.get().integrations.get(credential.integrationID))) return
          yield* credentials.activate(credentialID)
        }),
        // kilocode_change end
        update: Effect.fn("Integration.connection.update")((credentialID, updates) =>
          credentials.update(credentialID, updates),
        ),
        remove: Effect.fn("Integration.connection.remove")(function* (credentialID) {
          const credential = yield* credentials.get(credentialID)
          const value = credential?.value
          const revoke =
            credential && value?.type === "oauth"
              ? state.get().integrations.get(credential.integrationID)?.implementations.get(value.methodID)?.revoke
              : undefined
          if (credential && value?.type === "oauth" && revoke)
            yield* revoke(value).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("remote sign-out was not confirmed; removing the local credential", {
                  integrationID: credential.integrationID,
                  cause,
                }),
              ),
            )
          yield* credentials.remove(credentialID)
        }),
        status: Effect.fn("Integration.connection.status")(function* (input) {
          const key = statusKey(input.integrationID, input.connection)
          if (Equal.equals(statuses.get(key), input.status)) return
          if (input.status) statuses.set(key, input.status)
          if (!input.status) statuses.delete(key)
          yield* bus.publish(Integration.Event.Updated, {})
        }),
      },
      oauth: {
        connect: connectOAuth,
        status: Effect.fn("Integration.oauth.status")(function* (input) {
          const attempt = (yield* SynchronizedRef.get(attempts)).get(input.attemptID)
          if (!attempt || attempt.integrationID !== input.integrationID) return yield* new AttemptNotFoundError(input)
          if (attempt.status === "failed") {
            return { status: attempt.status, message: attempt.message ?? "Authorization failed", time: attempt.time }
          }
          // kilocode_change start - managed-account: a held managed attempt reports its recognition fields
          // A claimed confirmation is publishing: report pending so no chooser is resurrected during the write.
          if (attempt.status === "pending" && attempt.confirmation && !attempt.completing) {
            if (attempt.time.expires <= (yield* Clock.currentTimeMillis))
              return { status: "expired" as const, time: attempt.time }
            const { displayName, email, name } = attempt.confirmation
            return {
              status: "confirm" as const,
              confirmation: { displayName, email, ...(name === undefined ? {} : { name }) },
              time: attempt.time,
            }
          }
          // kilocode_change end
          return { status: attempt.status, time: attempt.time }
        }),
        complete: Effect.fn("Integration.oauth.complete")(function* (input) {
          const attempt = yield* SynchronizedRef.modify(attempts, (current) => {
            const match = current.get(input.attemptID)
            if (!match || match.integrationID !== input.integrationID) return [undefined, current]
            if (match.status === "pending" && match.confirmation) return [match, current] // kilocode_change(managed-account)
            if (match.status !== "pending" || match.completing) return [match, current]
            if (match.authorization.mode === "code" && input.code === undefined) return [match, current]
            return [match, new Map(current).set(input.attemptID, { ...match, completing: true })]
          })
          if (!attempt) return yield* new AttemptNotFoundError(input)
          if (attempt.status !== "pending") return
          if (attempt.confirmation) return // kilocode_change(managed-account) - a complete retry must not restage a hold
          // The attempt still settles through its callback; clients keep polling status for the result.
          if (attempt.authorization.mode === "auto" && attempt.authorization.submit && input.code !== undefined)
            return yield* authorize(attempt.authorization.submit(input.code))
          if (attempt.authorization.mode === "code" && input.code === undefined) {
            return yield* new CodeRequiredError({ attemptID: input.attemptID })
          }
          if (attempt.completing)
            return yield* Effect.die(new Error(`OAuth attempt already completing: ${input.attemptID}`))
          const callback =
            attempt.authorization.mode === "auto"
              ? attempt.authorization.callback
              : attempt.authorization.callback(input.code as string)
          const exit = yield* authorize(callback).pipe(Effect.exit)
          yield* settle(input.attemptID, exit)
          // kilocode_change start - managed-account: a typed managed failure keeps its shape for the connect edge
          if (!Exit.isFailure(exit)) return
          if (attempt.managed) {
            const error = Cause.squash(exit.cause)
            const cause = error instanceof AuthorizationError ? error.cause : error
            return yield* Effect.fail(
              new AuthorizationError({
                cause: cause instanceof ManagedFailure ? cause : new ManagedFailure({ cause: exit.cause }),
              }),
            )
          }
          // kilocode_change end
          return yield* exit // kilocode_change(managed-account) - non-managed attempts keep the raw exit
        }), // kilocode_change(managed-account) - complete preserves an already-held attempt
        // kilocode_change start - managed-account: confirm publishes only a held managed attempt of this integration
        confirm: (input) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const clock = yield* Clock.Clock
              type Claim =
                | { kind: "missing" | "not_held" }
                | { kind: "expired"; scope: Scope.Closeable }
                | { kind: "claimed"; confirmation: NonNullable<PendingAttempt["confirmation"]> }
              const claim = yield* SynchronizedRef.modify<Map<AttemptID, AttemptEntry>, Claim>(attempts, (current) => {
                const match = current.get(input.attemptID)
                if (!match || match.integrationID !== input.integrationID || match.status !== "pending")
                  return [{ kind: "missing" }, current]
                if (!match.confirmation || !match.managed || match.completing || match.persisting)
                  return [{ kind: "not_held" }, current]
                const now = clock.currentTimeMillisUnsafe()
                if (match.time.expires <= now)
                  return [
                    { kind: "expired", scope: match.scope },
                    new Map(current).set(input.attemptID, {
                      status: "expired",
                      integrationID: match.integrationID,
                      time: match.time,
                      removeAt: now + terminalRetention,
                    }),
                  ]
                return [
                  { kind: "claimed", confirmation: match.confirmation },
                  new Map(current).set(input.attemptID, { ...match, completing: true }),
                ]
              })
              if (claim.kind === "expired") yield* close(claim.scope)
              if (claim.kind === "not_held")
                return yield* new AuthorizationError({
                  cause: new ManagedFailure({ cause: "OAuth attempt is not a live held managed attempt" }),
                })
              if (claim.kind !== "claimed") return yield* new AttemptNotFoundError(input)
              const { confirmation } = claim
              const exit = yield* restore(Effect.suspend(confirmation.confirm)).pipe(Effect.exit)
              yield* settle(input.attemptID, exit, false)
              if (Exit.isFailure(exit)) {
                const error = Cause.squash(exit.cause)
                const cause = error instanceof AuthorizationError ? error.cause : error
                return yield* Effect.fail(
                  new AuthorizationError({
                    cause: cause instanceof ManagedFailure ? cause : new ManagedFailure({ cause: exit.cause }),
                  }),
                )
              }
              return {
                displayName: exit.value.type === "active" ? exit.value.displayName : confirmation.displayName,
                confirmationRequired: false as const,
              }
            }),
          ).pipe(Effect.withSpan("Integration.oauth.confirm")),
        // kilocode_change end
        // kilocode_change start - carry the optional denial into the atomic cancel operation
        cancel: Effect.fn("Integration.oauth.cancel")(<Denied = never>(
          input: { readonly integrationID: ID; readonly attemptID: AttemptID },
          denyManaged?: Denied,
        ) =>
          // kilocode_change end
          cancel(
            attempts,
            input,
            Effect.logInfo("integration oauth attempt closed", {
              integrationID: input.integrationID,
              attemptID: input.attemptID,
              reason: "cancelled",
            }),
            denyManaged, // kilocode_change
          ),
        ),
      },
      command: {
        connect: connectCommand,
        status: Effect.fn("Integration.command.status")(function* (input) {
          const attempt = (yield* SynchronizedRef.get(commandAttempts)).get(input.attemptID)
          if (!attempt || attempt.integrationID !== input.integrationID) return yield* new AttemptNotFoundError(input)
          if (attempt.status === "pending") {
            return {
              status: attempt.status,
              ...(attempt.message ? { message: attempt.message } : {}),
              time: attempt.time,
            }
          }
          if (attempt.status === "failed") {
            return { status: attempt.status, message: attempt.message ?? "Authentication failed", time: attempt.time }
          }
          return { status: attempt.status, time: attempt.time }
        }),
        cancel: Effect.fn("Integration.command.cancel")((input) => cancel(commandAttempts, input)),
      },
    })
  }),
)

const sameMethod = (a: Method, b: Method) => a.type === b.type && (!("id" in a) || !("id" in b) || a.id === b.id)

// Methods without a form reject answers when named; OAuth ignores answers it has no form for.
const answerError = (form: ReadonlyArray<Form.Field> | undefined, answer: Form.Answer, method?: string) => {
  if (form) return Form.validateFields(form) ?? Form.validateAnswer(form, answer)
  if (method && Object.keys(answer).length > 0) return `${method} method does not accept a form answer`
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Credential.node, Bus.node, AppProcess.node],
})

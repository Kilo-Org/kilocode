export * as Permission from "./permission.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { isRecord } from "@opencode/util/record"
import path from "node:path"
import { Context, Deferred, Effect, Layer, Option, Schema, Scope } from "effect"
import { Permission } from "@opencode/schema/permission"
import type { Tool } from "@opencode/schema/tool"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import { Environment } from "./environment/index.js"
import { Location } from "./location.js"
import { Machines } from "./machine/machines.js"
import { ManagedPolicy } from "./managed-policy.js"
import { Agent } from "./agent.js"
import { SessionErrors } from "./session/error.js"
import { SessionSchema } from "./session/schema.js"
import { SessionStore } from "./session/store.js"
import { PermissionPolicy } from "./permission/policy.js"
import { PermissionSaved } from "./permission/saved.js"
import { PluginHooks } from "./plugin/hooks.js"

export * as Policy from "./permission/policy.js"
const PermissionEffect = Permission.Effect
export { PermissionEffect as Effect }
export { Rule, Ruleset } from "@opencode/schema/permission"
const missingAgentPermissions: Permission.Ruleset = [{ action: "*", resource: "*", effect: "deny" }]

// kilocode_change start - stale approval and revalidation helpers
const changedMessage =
  "Organization permission policy changed before execution. Retry the operation for a new authorization."

function samePin(a?: ApprovalPin, b?: ApprovalPin) {
  if (!a || !b) return !a && !b
  return (
    a.cause === b.cause &&
    a.human === b.human &&
    a.oneTime === b.oneTime &&
    a.revision === b.revision &&
    a.scope === b.scope
  )
}
// kilocode_change end

export const ID = Permission.ID
export type ID = typeof ID.Type

export const Source = Permission.Source
export type Source = typeof Source.Type

export const Request = Permission.Request
export type Request = typeof Request.Type

export const Reply = Permission.Reply
export type Reply = typeof Reply.Type

// kilocode_change start - approval is server-assigned, never ask input
export interface AssertInput extends Omit<Request, "id" | "message" | "approval"> {
  readonly id?: ID
  readonly agent?: Agent.ID
}
// kilocode_change end

/** The requester fields of a permission request made by a tool call. */
export const invocation = (context: Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">) => ({
  sessionID: context.sessionID,
  agent: context.agent,
  source: { type: "tool" as const, messageID: context.messageID, id: context.id },
})

// kilocode_change start - interactive human reply capability
export interface ReplyInput {
  readonly requestID: ID
  readonly reply: Reply
  readonly message?: string
  readonly interactive?: boolean
}
// kilocode_change end

export interface AskResult {
  readonly id: ID
  readonly effect: Permission.Effect
  // kilocode_change start - coarse refusal/approval result for direct ask callers
  readonly message?: string
  readonly reason?: Permission.RefusalReason
  readonly approval?: Permission.Approval
  // kilocode_change end
}

export { Event } from "@opencode/schema/permission"

/**
 * Rules that settle a request which would otherwise ask, for work nobody is present to answer, such as a schedule's
 * check. A request they do not allow is denied. Configured denies still win, as they are evaluated first.
 */
export const Unattended = Context.Reference<Permission.Ruleset | undefined>("@opencode/Permission/Unattended", {
  defaultValue: () => undefined,
})

export class DeclinedError extends Schema.TaggedError<DeclinedError>()("Permission.DeclinedError", {}) {}

export class CorrectedError extends Schema.TaggedError<CorrectedError>()("Permission.CorrectedError", {
  feedback: Schema.String,
}) {
  override get message() {
    return this.feedback
  }
}

export class BlockedError extends Schema.TaggedError<BlockedError>()("Permission.BlockedError", {
  rules: Permission.Ruleset,
  permission: Schema.String,
  resources: Schema.Array(Schema.String),
  reason: Schema.String.pipe(Schema.optional),
  code: Permission.RefusalReason.pipe(Schema.optional), // kilocode_change - coarse refusal reason
}) {
  override get message() {
    return this.reason ?? `Permission denied: ${this.permission}`
  }
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Permission.NotFoundError", {
  requestID: ID,
}) {}

// kilocode_change start - invalid or noninteractive replies are refused without resolving the request
export class ReplyRefusedError extends Schema.TaggedError<ReplyRefusedError>()("Permission.ReplyRefusedError", {
  requestID: ID,
  reason: Permission.RefusalReason,
}) {
  override get message() {
    if (this.reason === "one-time-only")
      return "Your organization requires a one-time approval for this action; reply once or reject."
    if (this.reason === "interactive-required") return "This approval requires an interactive reply from a person."
    return "This permission reply was refused; the request remains pending."
  }
}
// kilocode_change end

export type Error = BlockedError | CorrectedError

export { type EvaluateOptions, ignoresCase, pathActions } from "./permission/policy.js"

/** Path case-sensitivity options for the enclosing Location and any paired machines. */
export const evaluateOptions = Effect.gen(function* () {
  const environment = Option.getOrUndefined(yield* Effect.serviceOption(Environment.Service))
  const location = Option.getOrUndefined(yield* Effect.serviceOption(Location.Service))
  const machines = Option.getOrUndefined(yield* Effect.serviceOption(Machines.Service))
  const isServerLocation =
    (!environment || environment.id === Environment.localID) && location?.workspaceID === undefined
  const caseInsensitive =
    environment && !environment.local
      ? environment.path === path.win32
      : location?.workspaceID !== undefined
        ? false
        : undefined
  const machineCaseInsensitive =
    isServerLocation && machines
      ? (machine: string) => machines.caseInsensitive(Environment.ID.make(machine))
      : undefined
  if (caseInsensitive === undefined && machineCaseInsensitive === undefined) return undefined
  return {
    ...(caseInsensitive !== undefined ? { caseInsensitive } : {}),
    ...(machineCaseInsensitive ? { machineCaseInsensitive } : {}),
  } satisfies PermissionPolicy.EvaluateOptions
})

/**
 * What "Allow always" saves for a web URL: its site, so approving one page doesn't allow every URL. Rules match the URL
 * as written, so the site is kept as written, with and without a path. The site ends where URL parsing ends it,
 * including at `\`, which parsers treat as `/`. A URL with credentials or whitespace in its site
 * (`https://opencode.ai@evil.com` goes to evil.com) saves only itself. Rules treat `*` and `?` as wildcards, so a site
 * with either, such as `https://*`, gets no pattern, and neither does an unusual URL with either: no "Allow always".
 */
export function site(url: string) {
  const origin = /^https?:\/\/[^/\\?#@\s*]+(?=[/\\?#]|$)/i.exec(url)?.[0]
  if (origin) return [origin, `${origin}/*`]
  return /[*?]/.test(url) ? [] : [url]
}

export function evaluate(action: string, resource: string, ...rulesets: Permission.Ruleset[]): Permission.Rule {
  return PermissionPolicy.evaluate(PermissionPolicy.fromRules(...rulesets), action, resource)
}

/** True when every resource for `action` is denied; trailing narrow denies preserve a blanket deny while any `allow` or `ask` keeps the action reachable. */
export function isActionDenied(action: string, ...rulesets: Permission.Ruleset[]): boolean {
  return PermissionPolicy.isActionDenied(PermissionPolicy.fromRules(...rulesets), action)
}

export interface Interface {
  readonly close: Effect.Effect<void>
  readonly ask: (input: AssertInput) => Effect.Effect<AskResult, SessionErrors.NotFoundError>
  readonly assert: (input: AssertInput) => Effect.Effect<void, Error | SessionErrors.NotFoundError>
  /** Fails only when the rules deny the request; never asks the user. */
  readonly assertNotDenied: (input: AssertInput) => Effect.Effect<void, BlockedError | SessionErrors.NotFoundError>
  /** True only when the rules already allow the request; never asks the user. */
  readonly allows: (input: AssertInput) => Effect.Effect<boolean, SessionErrors.NotFoundError>
  readonly reply: (input: ReplyInput) => Effect.Effect<void, NotFoundError | ReplyRefusedError> // kilocode_change - reply refusal
  readonly get: (id: ID) => Effect.Effect<Request | undefined>
  readonly forSession: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<Request>>
  readonly list: () => Effect.Effect<ReadonlyArray<Request>>
  /**
   * Marks `call` as made by `parent`, such as a call inside a Code Mode program. It has an ID of its own but no row,
   * so until the scope closes, requests naming it as their source show on `parent`'s row.
   */
  readonly nested: (call: Tool.CallID, parent: Tool.CallID) => Effect.Effect<void, never, Scope.Scope>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}

// kilocode_change start - internal revalidation pin for stale approval detection
interface ApprovalPin {
  readonly cause: Permission.ApprovalCause
  readonly human: boolean
  readonly oneTime: boolean
  readonly revision?: number
  readonly scope?: string
}
// kilocode_change end

interface Pending {
  readonly request: Request
  readonly agent?: Agent.ID
  // kilocode_change start - a policy recheck can reject an answered prompt with BlockedError; pin detects stale approvals.
  readonly deferred: Deferred.Deferred<void, DeclinedError | CorrectedError | BlockedError>
  readonly pin?: ApprovalPin
  // kilocode_change end
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const location = yield* Location.Service
    const agents = yield* Agent.Service
    const sessions = yield* SessionStore.Service
    const saved = yield* PermissionSaved.Service
    const hooks = yield* PluginHooks.Service
    const options = yield* evaluateOptions
    const pending = new Map<ID, Pending>()
    const parents = new Map<string, Tool.CallID>()
    let closed = false

    const close = Effect.gen(function* () {
      closed = true
      yield* Effect.forEach(Array.from(pending.values()), (item) =>
        bus
          .publish(Permission.Event.Replied, {
            sessionID: item.request.sessionID,
            requestID: item.request.id,
            reply: "reject",
          })
          .pipe(Effect.ensuring(Deferred.fail(item.deferred, new DeclinedError()))),
      )
      pending.clear()
    }).pipe(Effect.uninterruptible)
    yield* Effect.addFinalizer(() => close)

    const savedPolicy = Effect.fnUntraced(function* () {
      return PermissionPolicy.fromRules(
        (yield* saved.list({ projectID: location.project.id })).map(
          (item): Permission.Rule => ({
            action: item.action,
            resource: item.resource,
            effect: "allow",
          }),
        ),
      )
    })

    const configured = Effect.fnUntraced(function* (sessionID: SessionSchema.ID, agentID?: Agent.ID) {
      const session = yield* sessions.get(sessionID)
      if (!session) return yield* new SessionErrors.NotFoundError({ sessionID })
      const agent = yield* agents.resolve(agentID ?? session.agent)
      return PermissionPolicy.fromRules(agent?.permissions ?? missingAgentPermissions, session.permissions ?? [])
    })

    const nested: Interface["nested"] = (call, parent) =>
      Effect.acquireRelease(
        // A call nested in a nested call shows on the row the outer one shows on.
        Effect.sync(() => void parents.set(call, parents.get(parent) ?? parent)),
        () => Effect.sync(() => void parents.delete(call)),
      )

    function row(source: AssertInput["source"]) {
      const parent = source && parents.get(source.id)
      return parent ? { ...source, id: parent } : source
    }

    // kilocode_change start - revalidation check option
    const evaluateInput = Effect.fnUntraced(function* (input: AssertInput, check?: { readonly revalidate?: boolean }) {
      // kilocode_change end
      const statements = ManagedPolicy.statements(yield* config.entries())
      const base = yield* configured(input.sessionID, input.agent)
      if (PermissionPolicy.evaluateAll(base, input.action, input.resources, options) === "deny")
        return { effect: "deny" as const, policy: base }
      const policy = ManagedPolicy.toolPolicy(statements, input, options)
      if (policy?.effect === "deny") return { effect: "deny" as const, message: policy.message, policy: base }
      const saveDenied = ManagedPolicy.saveDenied(statements, input, options)
      const saved = saveDenied ? undefined : yield* savedPolicy() // kilocode_change(permission) seam - expose only applicable saved approvals to hooks
      const effective = saved ? PermissionPolicy.fallback(base, saved) : base // kilocode_change(permission) seam
      const effect = PermissionPolicy.evaluateAll(effective, input.action, input.resources, options)
      const event = yield* hooks.trigger("permission", "evaluate", {
        sessionID: input.sessionID,
        agent: input.agent,
        action: input.action,
        resources: input.resources,
        metadata: input.metadata,
        source: row(input.source),
        effect,
        // kilocode_change start - approval provenance, refusal reason and pre-commit revalidation
        ...(check?.revalidate ? { revalidate: true } : {}),
        rules: [
          ...PermissionPolicy.relevant(base, input.action),
          ...(saved ? PermissionPolicy.relevant(saved, input.action) : []),
        ], // kilocode_change(permission) seam - preserve approval evidence without changing native evaluation
        configuredAllowed:
          PermissionPolicy.evaluateAll(
            base,
            input.action,
            input.resources.length > 0 ? input.resources : ["*"],
            options,
          ) === "allow", // kilocode_change(permission) seam - independent local allow evidence using Core's matching options
        unattended: yield* Unattended, // kilocode_change(permission) seam - the rules that settle an unanswered ask
        // kilocode_change end
      })
      // kilocode_change start - build coarse approval capabilities and preserve an internal revalidation pin
      const plan = event.approval
      const approval: Permission.Approval | undefined =
        event.effect === "ask" && plan
          ? {
              cause: plan.cause,
              ...(plan.revision !== undefined ? { revision: plan.revision } : {}),
              capabilities: {
                human: plan.human,
                once: true,
                always: !plan.oneTime && !saveDenied && (input.save?.length ?? 0) > 0,
                revalidate: plan.revision !== undefined,
              },
            }
          : undefined
      const pin: ApprovalPin | undefined = plan
        ? {
            cause: plan.cause,
            human: plan.human,
            oneTime: plan.oneTime,
            ...(plan.revision !== undefined ? { revision: plan.revision } : {}),
            ...(plan.scope !== undefined ? { scope: plan.scope } : {}),
          }
        : undefined
      const save = saveDenied || plan?.oneTime ? undefined : input.save
      const refusal = event.refusal
      // kilocode_change end
      const unattended = yield* Unattended
      // kilocode_change start - carry approval provenance and coarse refusal reasons through results
      if (event.effect !== "deny" && policy?.effect === "ask") {
        if (unattended === undefined)
          return {
            effect: "ask" as const,
            message: event.message,
            policy: effective,
            required: true,
            approval,
            pin,
            refusal,
          }
        return {
          effect: "deny" as const,
          message: `Permission ${input.action} needs approval, and nobody is present to give it`,
          policy: effective,
          code: refusal ?? (approval?.capabilities.human ? ("approval-required" as const) : undefined),
          pin,
        }
      }
      if (event.effect !== "ask" || unattended === undefined)
        return {
          effect: event.effect,
          message: event.message,
          policy: effective,
          save,
          approval,
          pin,
          refusal,
          code: refusal,
        }
      // kilocode_change end
      // When an evaluate hook downgraded `allow` to `ask`, unattended rules must explicitly allow the request
      // rather than inheriting the pre-hook `allow` from `effective`.
      const settled =
        effect === "ask" ? PermissionPolicy.override(effective, unattended) : PermissionPolicy.fromRules(unattended)
      if (
        (effect === "ask" || input.resources.length > 0) &&
        PermissionPolicy.evaluateAll(settled, input.action, input.resources, options) === "allow"
      )
        // kilocode_change start - carry internal pin through allow/deny results
        return { effect: "allow" as const, policy: effective, pin }
      return {
        effect: "deny" as const,
        message: `Permission ${input.action} needs approval, and nobody is present to give it`,
        policy: effective,
        code: refusal ?? (approval?.capabilities.human ? ("approval-required" as const) : undefined),
        pin,
      }
      // kilocode_change end
    })

    // kilocode_change start - revalidation helpers for pending approvals
    const pendingInput = (request: Request, agent?: Agent.ID): AssertInput => ({
      id: request.id,
      sessionID: request.sessionID,
      action: request.action,
      resources: request.resources,
      save: request.save,
      metadata: request.metadata,
      source: request.source,
      agent,
    })

    const revalidated = (item: Pending) =>
      Effect.gen(function* () {
        const result = yield* evaluateInput(pendingInput(item.request, item.agent), { revalidate: true }).pipe(
          Effect.catchTag("Session.NotFoundError", () => Effect.undefined),
        )
        if (!result) return { ok: true as const, result: undefined }
        if (result.effect === "deny")
          return {
            ok: false as const,
            error: new BlockedError({
              rules: PermissionPolicy.relevant(result.policy, item.request.action),
              permission: item.request.action,
              resources: item.request.resources,
              reason: result.message,
              code: result.code,
            }),
          }
        if (!samePin(item.pin, result.pin))
          return {
            ok: false as const,
            error: new BlockedError({
              rules: [],
              permission: item.request.action,
              resources: item.request.resources,
              reason: changedMessage,
              code: "policy-changed",
            }),
          }
        return { ok: true as const, result }
      })
    // kilocode_change end

    // kilocode_change start - refusal code on blocked errors
    const blocked = (
      input: AssertInput,
      result: {
        readonly policy: PermissionPolicy.Policy
        readonly message?: string
        readonly code?: Permission.RefusalReason
      },
    ) =>
      new BlockedError({
        rules: PermissionPolicy.relevant(result.policy, input.action),
        permission: input.action,
        resources: input.resources,
        reason: result.message,
        code: result.code,
      })
    // kilocode_change end

    // kilocode_change start - approval provenance on requests
    function request(
      input: AssertInput,
      result: {
        readonly message?: string
        readonly required?: boolean
        readonly save?: readonly string[]
        readonly approval?: Permission.Approval
      },
    ): Request {
      const base = input.metadata && withoutUndefined(input.metadata)
      const metadata = result.required ? { ...base, required: true } : base
      return {
        id: input.id ?? ID.create(),
        sessionID: input.sessionID,
        action: input.action,
        resources: input.resources,
        save: result.save,
        metadata,
        source: row(input.source),
        message: result.message,
        ...(result.approval ? { approval: result.approval } : {}),
      }
    }
    // kilocode_change end

    // kilocode_change start - carry approval pin on pending requests
    const create = (request: Request, agent?: Agent.ID, pin?: ApprovalPin) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const deferred = yield* Deferred.make<void, DeclinedError | CorrectedError | BlockedError>() // kilocode_change
          const item = { request, agent, deferred, ...(pin ? { pin } : {}) }
          // kilocode_change end
          if (closed) {
            yield* Deferred.fail(deferred, new DeclinedError())
            return item
          }
          if (pending.has(request.id))
            return yield* Effect.die(new Error(`Duplicate pending permission ID: ${request.id}`))
          pending.set(request.id, item)
          yield* bus
            .publish(Permission.Event.Asked, request)
            .pipe(Effect.onError(() => Effect.sync(() => pending.delete(request.id))))
          return item
        }),
      )

    const ask = Effect.fn("Permission.ask")(function* (input: AssertInput) {
      if (closed) return { id: input.id ?? ID.create(), effect: "deny" as const }
      const result = yield* evaluateInput(input)
      const value = request(input, result)
      if (result.effect === "ask") yield* create(value, input.agent, result.pin) // kilocode_change - approval pin
      // kilocode_change start - coarse refusal/approval result for direct ask callers
      return {
        id: value.id,
        effect: result.effect,
        ...(result.message !== undefined ? { message: result.message } : {}),
        ...(result.code !== undefined ? { reason: result.code } : {}),
        ...(value.approval ? { approval: value.approval } : {}),
      }
      // kilocode_change end
    })

    const assert = Effect.fn("Permission.assert")((input: AssertInput) =>
      Effect.gen(function* () {
        if (closed) return yield* Effect.die(new DeclinedError())
        const result = yield* evaluateInput(input)
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (result.effect === "deny") return yield* blocked(input, result)
            if (result.effect === "allow") return
            const item = yield* create(request(input, result), input.agent, result.pin) // kilocode_change - approval pin
            // kilocode_change start - deferred tunnel
            yield* restore(Deferred.await(item.deferred)).pipe(
              // kilocode_change end
              // Deliberate defect tunnel: leaves wrap execution in blanket `mapError`, which
              // must not convert a user's decline into model-facing tool output. The decline
              // resurfaces as a typed failure at SessionModelRequest.executeTool. A decline
              // WITH feedback (CorrectedError) intentionally stays typed so the leaf can turn
              // it into ToolFailure and the model continues.
              Effect.catchTag("Permission.DeclinedError", (error) => Effect.die(error)),
              Effect.ensuring(
                Effect.sync(() => {
                  pending.delete(item.request.id)
                }),
              ),
            )
            // kilocode_change start - the evaluation above ran before the prompt was answered. An organization
            // switch or a policy that changed or expired while the prompt was pending must deny the call now,
            // instead of running it under the approval of a policy that no longer applies. Revalidate against
            // freshly refreshed policy metadata immediately before execution.
            const settled = yield* evaluateInput(input, { revalidate: true }).pipe(
              Effect.catchTag("Session.NotFoundError", () => Effect.undefined),
            )
            if (!settled) return
            if (settled.effect === "deny")
              return yield* new BlockedError({
                rules: PermissionPolicy.relevant(settled.policy, input.action),
                permission: input.action,
                resources: input.resources,
                reason: settled.message,
                code: settled.code,
              })
            if (samePin(item.pin, settled.pin)) return
            return yield* new BlockedError({
              rules: [],
              permission: input.action,
              resources: input.resources,
              reason: changedMessage,
              code: "policy-changed",
            })
            // kilocode_change end
          }),
        )
      }),
    )

    const assertNotDenied = Effect.fn("Permission.assertNotDenied")(function* (input: AssertInput) {
      const result = yield* evaluateInput(input)
      if (result.effect !== "deny") return
      return yield* blocked(input, result)
    })

    const allows = Effect.fn("Permission.allows")(function* (input: AssertInput) {
      if (closed) return false
      return (yield* evaluateInput(input)).effect === "allow"
    })

    const reply = Effect.fn("Permission.reply")((input: ReplyInput) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const existing = pending.get(input.requestID)
          if (!existing) return yield* new NotFoundError({ requestID: input.requestID })
          const approval = existing.request.approval // kilocode_change - approval capabilities
          // kilocode_change start - invalid or automated replies are refused without resolving the request
          if (input.reply !== "reject") {
            if (approval?.capabilities.human === true && input.interactive !== true)
              return yield* new ReplyRefusedError({ requestID: input.requestID, reason: "interactive-required" })
            if (
              input.reply === "always" &&
              approval?.cause === "organization-policy" &&
              approval.capabilities.always === false
            )
              return yield* new ReplyRefusedError({ requestID: input.requestID, reason: "one-time-only" })
          }
          // kilocode_change end
          yield* bus.publish(Permission.Event.Replied, {
            sessionID: existing.request.sessionID,
            requestID: existing.request.id,
            reply: input.reply,
          })

          if (input.reply === "reject") {
            yield* Deferred.fail(
              existing.deferred,
              input.message ? new CorrectedError({ feedback: input.message }) : new DeclinedError(),
            )
            pending.delete(input.requestID)
            for (const [id, item] of pending) {
              if (item.request.sessionID !== existing.request.sessionID) continue
              if (item.request.source?.messageID !== existing.request.source?.messageID) continue
              yield* bus.publish(Permission.Event.Replied, {
                sessionID: item.request.sessionID,
                requestID: item.request.id,
                reply: "reject",
              })
              // Feedback applies to the whole batch, so parallel asks don't end the step.
              yield* Deferred.fail(
                item.deferred,
                input.message ? new CorrectedError({ feedback: input.message }) : new DeclinedError(),
              )
              pending.delete(id)
            }
            return
          }

          // kilocode_change start - revalidate scope, resources and revision immediately before committing
          const checked = yield* revalidated(existing)
          if (!checked.ok) {
            pending.delete(input.requestID)
            yield* Deferred.fail(existing.deferred, checked.error)
            return
          }
          // kilocode_change end
          // kilocode_change start - respect one-time approval capability before persisting
          if (input.reply === "always" && existing.request.save?.length && approval?.capabilities.always !== false) {
            // kilocode_change end
            yield* saved.add({
              projectID: location.project.id,
              action: existing.request.action,
              resources: existing.request.save,
            })
          }
          yield* Deferred.succeed(existing.deferred, undefined)
          pending.delete(input.requestID)
          if (input.reply !== "always" || !existing.request.save?.length) return

          for (const [id, item] of pending) {
            if (item.request.metadata?.required === true) continue
            // kilocode_change start - human-only asks stay pending and followers revalidate before release
            if (item.request.approval?.capabilities.human === true) continue
            const checked = yield* revalidated(item)
            if (!checked.ok || checked.result?.effect !== "allow") continue
            // kilocode_change end
            yield* bus.publish(Permission.Event.Replied, {
              sessionID: item.request.sessionID,
              requestID: item.request.id,
              reply: "always",
            })
            yield* Deferred.succeed(item.deferred, undefined)
            pending.delete(id)
          }
        }),
      ),
    )

    const list = Effect.fn("Permission.list")(function* () {
      return Array.from(pending.values(), (item) => item.request)
    })

    const get = Effect.fn("Permission.get")(function* (id: ID) {
      return pending.get(id)?.request
    })

    const forSession = Effect.fn("Permission.forSession")(function* (sessionID: SessionSchema.ID) {
      return Array.from(pending.values(), (item) => item.request).filter((request) => request.sessionID === sessionID)
    })

    return Service.of({ ask, assert, assertNotDenied, allows, reply, get, forSession, list, nested, close })
  }),
)

// Tools copy optional inputs straight into metadata, nested objects included; undefined values are not JSON
// and would fail the HttpApi response encoder when clients list pending requests.
function withoutUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, isRecord(value) ? withoutUndefined(value) : value]),
  )
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Bus.node,
    Config.node,
    Environment.node,
    Location.node,
    Machines.node,
    Agent.node,
    SessionStore.node,
    PermissionSaved.node,
    PluginHooks.node,
  ],
})

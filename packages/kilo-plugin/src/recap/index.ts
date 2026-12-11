export * as KiloRecap from "./index"

import { Config } from "@opencode/core/config"
import { Form } from "@opencode/core/form"
import { Generate } from "@opencode/core/generate"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Service, type Info } from "@opencode/core/model"
import { Session } from "@opencode/core/session"
import { define } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import { KiloRecapRpc } from "@opencode/schema/kilocode/recap"
import { Model } from "@opencode/schema/model"
import type { SessionMessage } from "@opencode/schema/session-message"
import { Cause, Clock, DateTime, Deferred, Effect, FiberMap, Option, Schema, Stream } from "effect"
import { RecapGenerate } from "./generate"

const PREFIX = "recap:"
const SEEN = "seen:"
const MINIMAL = ["none", "minimal", "low"]
const decodeState = Schema.decodeUnknownOption(KiloRecapRpc.State)

export const Plugin = define({
  id: "kilocode.recap",
  effect: Effect.fn("KiloRecapPlugin")(function* (ctx) {
    const config = yield* Effect.serviceOption(Config.Service)
    const models = yield* Effect.serviceOption(Service)
    const generateService = yield* Effect.serviceOption(Generate.Service)
    const sessions = yield* Effect.serviceOption(Session.Service)
    const forms = yield* Effect.serviceOption(Form.Service)

    const jobs = yield* FiberMap.make<string>()
    const inFlight = new Map<string, Deferred.Deferred<KiloRecapRpc.State | null>>()

    const read = Effect.fn("KiloRecapPlugin.read")(function* (sessionID: string) {
      const state = Option.getOrUndefined(decodeState(yield* ctx.storage.get(PREFIX + sessionID)))
      // Drop stale generating markers left behind by a previous process crash/restart.
      if (state?.status === "generating" && !inFlight.has(sessionID)) return undefined
      // Drop a recap an earlier generator budget clipped, so the next check regenerates it at the same cursor.
      if (state?.status === "ready" && KiloRecapRpc.isClipped(state.text)) return undefined
      return state
    })

    const readSeen = Effect.fn("KiloRecapPlugin.readSeen")(function* (sessionID: string) {
      const value = yield* ctx.storage.get(SEEN + sessionID)
      return typeof value === "number" ? value : undefined
    })

    const markSeen = Effect.fn("KiloRecapPlugin.markSeen")(function* (sessionID: string) {
      yield* ctx.storage.set(SEEN + sessionID, yield* Clock.currentTimeMillis)
    })

    const publish = {
      emit: (_event: KiloRecapRpc.Updated): Effect.Effect<void, unknown> => Effect.void,
    }

    const write = Effect.fn("KiloRecapPlugin.write")(function* (
      sessionID: Session.ID,
      state: KiloRecapRpc.State | undefined,
    ) {
      yield* state ? ctx.storage.set(PREFIX + sessionID, state) : ctx.storage.remove(PREFIX + sessionID)
      yield* publish
        .emit({ sessionID, recap: state && state.status !== "dismissed" ? state : null })
        .pipe(Effect.catchCause((cause) => Effect.logWarning("failed to publish recap update", { sessionID, cause })))
    })

    const readSettings = Effect.fn("KiloRecapPlugin.settings")(function* () {
      const raw = Option.isSome(config) ? KiloConfigPolicy.sessionRecapConfig(yield* config.value.entries()) : {}
      return RecapGenerate.resolveSettings(raw, process.env)
    })

    const selectModel = Effect.fn("KiloRecapPlugin.model")(function* (sessionModel?: Model.Ref) {
      if (Option.isNone(models)) return sessionModel
      const available = yield* models.value.available()
      const title = yield* ctx.agent.get({ agentID: Agent.ID.make("title") }).pipe(
        Effect.map((result) => result.data.model),
        Effect.orElseSucceed(() => undefined),
      )
      const configured =
        title && available.find((item) => item.providerID === title.providerID && item.id === title.id)
      if (configured) return reference(configured, title.variant)
      if (sessionModel) {
        const small = yield* models.value.small(sessionModel.providerID)
        if (small) return reference(small)
        const exact = yield* models.value.get(sessionModel.providerID, sessionModel.id)
        if (exact) return reference(exact)
      }
      const primary = yield* models.value.default()
      if (!primary) return undefined
      return reference((yield* models.value.small(primary.providerID)) ?? primary)
    })

    const runtime: RecapGenerate.Runtime = {
      model: selectModel,
      text: (input) => {
        if (Option.isSome(generateService)) {
          return generateService.value.text({
            prompt: input.prompt,
            system: input.system,
            ...(input.model ? { model: input.model } : {}),
          })
        }
        return ctx.experimental.generate
          .text({
            prompt: `${input.system}\n\n${input.prompt}`,
            ...(input.model ? { model: input.model } : {}),
          })
          .pipe(Effect.map((result) => result.text))
      },
    }

    const isBusy = Effect.fn("KiloRecapPlugin.isBusy")(function* (sessionID: Session.ID) {
      if (Option.isSome(sessions)) {
        if ((yield* sessions.value.active).has(sessionID)) return true
        const inbox = yield* sessions.value.inbox(sessionID).pipe(Effect.orElseSucceed(() => []))
        if (inbox.some((item) => item.type !== "synthetic")) return true
      }
      const permissions = yield* ctx.permission.list({ sessionID }).pipe(Effect.orElseSucceed(() => []))
      if (permissions.length > 0) return true
      if (Option.isSome(forms)) {
        const pending = yield* forms.value.list({ sessionID }).pipe(Effect.orElseSucceed(() => []))
        if (pending.length > 0) return true
      }
      return false
    })

    const runGeneration = Effect.fn("KiloRecapPlugin.runGeneration")(function* (input: {
      readonly sessionID: Session.ID
      readonly source: KiloRecapRpc.Source
      readonly messages: ReadonlyArray<SessionMessage.Info>
      readonly sessionModel?: Model.Ref
    }) {
      const existing = inFlight.get(input.sessionID)
      if (existing) return yield* Deferred.await(existing)

      const cursorMessageID = RecapGenerate.cursor(input.messages)
      if (!cursorMessageID) return null

      const deferred = yield* Deferred.make<KiloRecapRpc.State | null>()
      inFlight.set(input.sessionID, deferred)

      const startedAt = yield* Clock.currentTimeMillis
      const generating: KiloRecapRpc.State = {
        sessionID: input.sessionID,
        status: "generating",
        cursorMessageID,
        source: input.source,
        updatedAt: startedAt,
      }
      yield* write(input.sessionID, generating)

      const task = Effect.gen(function* () {
        const text = yield* RecapGenerate.generate(
          { messages: input.messages, sessionModel: input.sessionModel },
          runtime,
        )
        const current = yield* read(input.sessionID)
        const unchanged = current?.status === "generating" && current.cursorMessageID === cursorMessageID
        const busy = input.source === "auto" && (!(yield* readSettings()).enabled || (yield* isBusy(input.sessionID)))
        if (!unchanged || busy) {
          if (unchanged && busy) yield* write(input.sessionID, undefined)
          return null
        }
        if (!text) {
          yield* write(input.sessionID, undefined)
          return null
        }
        const ready: KiloRecapRpc.State = {
          sessionID: input.sessionID,
          status: "ready",
          text,
          cursorMessageID,
          source: input.source,
          updatedAt: yield* Clock.currentTimeMillis,
        }
        yield* write(input.sessionID, ready)
        return ready
      }).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            if (inFlight.get(input.sessionID) === deferred) inFlight.delete(input.sessionID)
            const value = exit._tag === "Success" ? exit.value : null
            yield* Deferred.succeed(deferred, value).pipe(Effect.ignore)
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("session recap task failed", { sessionID: input.sessionID, cause }),
        ),
      )

      yield* FiberMap.run(jobs, input.sessionID, task)
      return yield* Deferred.await(deferred)
    })

    const dismiss = Effect.fn("KiloRecapPlugin.dismiss")(function* (sessionID: Session.ID) {
      yield* FiberMap.remove(jobs, sessionID)
      const stored = yield* read(sessionID)
      const cursorMessageID =
        stored?.cursorMessageID ??
        RecapGenerate.cursor(
          yield* ctx.session.context({ sessionID }).pipe(Effect.orElseSucceed(() => [] as SessionMessage.Info[])),
        )
      if (!cursorMessageID) {
        if (stored) yield* write(sessionID, undefined)
        return
      }
      yield* write(sessionID, {
        sessionID,
        status: "dismissed",
        cursorMessageID,
        updatedAt: yield* Clock.currentTimeMillis,
      })
    })

    const generateManual = Effect.fn("KiloRecapPlugin.generateManual")(function* (sessionID: Session.ID) {
      const session = yield* ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))
      if (!session) return null
      const messages = yield* ctx.session.context({ sessionID }).pipe(Effect.orElseSucceed(() => []))
      if (!RecapGenerate.hasConversation(messages)) return null
      return yield* runGeneration({
        sessionID,
        source: "manual",
        messages,
        sessionModel: session.model,
      })
    })

    /** A recap belongs to a root session that exists and is not archived or rewound. */
    const eligible = Effect.fn("KiloRecapPlugin.eligible")(function* (sessionID: Session.ID) {
      const session = yield* ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))
      if (!session || session.parentID !== undefined || session.time.archived !== undefined || session.revert !== undefined)
        return undefined
      return session
    })

    const checkAuto = Effect.fn("KiloRecapPlugin.checkAuto")(function* (input: KiloRecapRpc.CheckInput) {
      const settings = yield* readSettings()
      if (!settings.enabled) return null

      const session = yield* eligible(input.sessionID)
      if (!session) return null

      // Away time counts from when any client last had the session on screen. Sessions never viewed since this was
      // tracked fall back to idle time. The away threshold is the cheapest guard and the one most returns fail, so it
      // runs before the busy check and the transcript load.
      const now = yield* Clock.currentTimeMillis
      const lastSeen = yield* readSeen(input.sessionID)
      yield* markSeen(input.sessionID)
      const since = lastSeen ?? (session.time.idle !== undefined ? DateTime.toEpochMillis(session.time.idle) : undefined)
      if (since === undefined || now - since < settings.awayMs) return null

      if (yield* isBusy(input.sessionID)) return null

      const messages = yield* ctx.session.context({ sessionID: input.sessionID }).pipe(Effect.orElseSucceed(() => []))
      const cursorMessageID = RecapGenerate.cursor(messages)
      if (!cursorMessageID || !RecapGenerate.hasConversation(messages)) return null
      if (!RecapGenerate.hasEnoughHistory(messages, settings.minTurns)) return null

      const stored = yield* read(input.sessionID)
      if (stored && stored.cursorMessageID === cursorMessageID) {
        if (stored.status === "dismissed") return null
        if (stored.status === "ready") return stored
        const running = inFlight.get(input.sessionID)
        if (running) return yield* Deferred.await(running)
      }

      return yield* runGeneration({
        sessionID: input.sessionID,
        source: "auto",
        messages,
        sessionModel: session.model,
      })
    })

    const registration = yield* ctx.rpc
      .register(KiloRecapRpc.Definition, {
        settings: () => readSettings().pipe(Effect.map(({ enabled, source }) => ({ enabled, source }))),
        get: Effect.fn(function* (input) {
          const state = yield* read(input.sessionID)
          if (!state || state.status === "dismissed") return null
          if (state.source !== "manual" && !(yield* readSettings()).enabled) return null
          return state
        }),
        check: (input) => checkAuto(input),
        seen: (input) =>
          Effect.gen(function* () {
            // Only a session that could earn a recap may record a last-seen time, so a stale, foreign or ineligible ID
            // cannot write a key that later suppresses a recap.
            if (!(yield* readSettings()).enabled) return {}
            if (!(yield* eligible(input.sessionID))) return {}
            yield* markSeen(input.sessionID)
            return {}
          }),
        generate: (input) => generateManual(input.sessionID),
        dismiss: (input) => dismiss(input.sessionID).pipe(Effect.as({})),
      })
      .pipe(Effect.orDie)

    publish.emit = (event) => registration.events.emit("updated", event).pipe(Effect.asVoid)

    yield* ctx.command
      .transform((editor) => {
        editor.add({
          name: "recap",
          description: "Summarize where this session left off",
          execute: (input) =>
            Effect.gen(function* () {
              const arg = input.prompt.text.trim().toLowerCase()
              if (arg === "dismiss" || arg === "clear") {
                yield* dismiss(input.sessionID)
                return
              }
              yield* generateManual(input.sessionID)
            }),
        })
      })
      .pipe(Effect.orDie)

    yield* ctx.event
      .subscribe({ types: ["session.execution.started", "session.deleted"] })
      .pipe(
        Stream.runForEach((event) => {
          const sessionID = event.data.sessionID
          if (event.type === "session.deleted") {
            return FiberMap.remove(jobs, sessionID).pipe(
              // Each removal is isolated so one failure cannot skip the other key.
              Effect.andThen(
                Effect.all(
                  [PREFIX, SEEN].map((prefix) =>
                    ctx.storage.remove(prefix + sessionID).pipe(
                      Effect.catchCause((cause) =>
                        Effect.logWarning("failed to clear a deleted session recap", { sessionID, prefix, cause }),
                      ),
                    ),
                  ),
                  { discard: true },
                ),
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning("failed to clear a deleted session recap", { sessionID, cause }),
              ),
            )
          }
          return FiberMap.remove(jobs, sessionID).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                // Read the raw stored state: `read` treats a generating marker without an in-flight job as stale and
                // hides it, which would skip the clear and leave clients showing the generating spinner.
                const stored = Option.getOrUndefined(decodeState(yield* ctx.storage.get(PREFIX + sessionID)))
                if (!stored || stored.status === "dismissed") return
                yield* write(sessionID, undefined)
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("failed to clear recap on execution start", { sessionID, cause }),
            ),
          )
        }),
        Effect.forkScoped({ startImmediately: true }),
      )
  }),
})

function reference(info: Info, variant?: string) {
  const selected = variant ?? MINIMAL.find((id) => info.variants.some((item) => item.id === id))
  return Model.Ref.make({
    providerID: info.providerID,
    id: info.id,
    ...(selected ? { variant: Model.VariantID.make(selected) } : {}),
  })
}

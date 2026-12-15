import { expect } from "bun:test"
import { Bus } from "@opencode/core/bus"
import { ModelResolver } from "@opencode/core/model-resolver"
import { Rpc } from "@opencode/core/rpc"
import { SessionRunnerModel } from "@opencode/core/session/runner/model"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Money } from "@opencode/schema/money"
import { Project } from "@opencode/schema/project"
import { Provider } from "@opencode/schema/provider"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionStatusEvent } from "@opencode/schema/session-status-event"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { DateTime, Effect, Fiber, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { testEffect } from "../../core/test/lib/effect"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { Location } from "@opencode/core/location"
import { tempLocationLayer } from "../../core/test/fixture/location"
import { KiloHost } from "../src/host"

const it = testEffect(PluginTestLayer)
const kilo = Provider.ID.make("kilo")
const diagnostic = "Failed to load the Kilo model catalog (HTTP 503). Check your connection and credentials."
const Definition = Rpc.define({
  id: KiloGatewayRpc.Definition.id,
  methods: { models: KiloGatewayRpc.Definition.methods.models },
  events: {},
})
const session = Session.Info.make({
  id: Session.ID.create(),
  projectID: Project.ID.global,
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
  location: { directory: AbsolutePath.make("/catalog-errors") },
})

// Compile the upstream runner node through the actual host replacement and its declared dependencies.
const runner = (
  resolver: Pick<ModelResolver.Interface, "resolve" | "resolveModel"> &
    Partial<Pick<ModelResolver.Interface, "fallback">>,
  rpc: Rpc.Interface,
) =>
  LayerNode.compile(LayerNode.group([SessionRunnerModel.node, Bus.node]), {
    replacements: [
      ...KiloHost.overrides,
      Location.node.replace(tempLocationLayer),
      ModelResolver.node.replace(
        Layer.succeed(ModelResolver.Service, {
          resolve: resolver.resolve,
          resolveModel: resolver.resolveModel,
          fallback: resolver.fallback ?? (() => Effect.undefined),
          resolveImage: () => Effect.undefined,
          resolveVideo: () => Effect.undefined,
          resolveDecision: () => Effect.undefined,
        }),
      ),
      Rpc.node.replace(Layer.succeed(Rpc.Service, rpc)),
    ],
  })

const selected = {
  ...Model.Info.default(Provider.ID.openai, Model.ID.make("fixture")),
  package: "@opencode/ai/providers/openai",
}
const choice = {
  ...session,
  model: { providerID: selected.providerID, id: selected.id, variant: Model.VariantID.make("high") },
}
const primary = { kind: "primary", agent: Agent.ID.make("build") } as const
const peer = { ...selected, id: Model.ID.make("peer") }
const prepare = (models: SessionRunnerModel.Interface) => models.select(choice, () => Effect.succeed([selected]))

it.effect("does not wait for cold, unprepared, disabled or disconnected selections", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      const unavailable = (rows: Model.Info[]) =>
        models.resolve(choice, () => Effect.succeed(rows), primary).pipe(Effect.flip)
      expect(yield* unavailable([peer])).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
      yield* prepare(models)
      expect(yield* unavailable([])).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
      yield* prepare(models)
      expect(yield* unavailable([peer, { ...selected, enabled: false }])).toBeInstanceOf(
        SessionRunnerModel.ModelUnavailableError,
      )
      // The next prompt cannot use another preparation's successful preflight.
      expect(yield* unavailable([peer])).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
    }).pipe(
      Effect.provide(
        runner(
          {
            resolve: () => Effect.undefined,
            resolveModel: () => Effect.die("Unexpected model resolution"),
          },
          rpc,
        ),
      ),
    )
  }),
)

it.effect("closes the gap between a miss and subscription without delaying title requests", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const resolved = SessionRunnerModel.resolved(yield* ModelResolver.fromCatalogModel(selected), selected)
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      yield* prepare(models)
      const title = yield* models
        .resolve(choice, () => Effect.succeed([]), { ...primary, kind: "title" })
        .pipe(Effect.flip)
      expect(title).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
      let reads = 0
      expect(yield* models.resolve(choice, () => Effect.succeed(reads++ ? [selected] : [peer]), primary)).toBe(resolved)
    }).pipe(
      Effect.provide(
        runner(
          {
            resolve: () => Effect.undefined,
            resolveModel: () => Effect.succeed(resolved),
          },
          rpc,
        ),
      ),
    )
  }),
)

it.effect("rechecks the exact selection on catalog updates before resolving one primary request", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const resolved = SessionRunnerModel.resolved(yield* ModelResolver.fromCatalogModel(selected), selected)
    const calls: Model.Info[] = []
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      const bus = yield* Bus.Service
      const statuses: SessionStatusEvent.Info[] = []
      yield* bus.subscribe(SessionStatusEvent.Status).pipe(
        Stream.runForEach(({ data }) => Effect.sync(() => statuses.push(data.status))),
        Effect.forkScoped({ startImmediately: true }),
      )
      const rows = [peer, { ...selected, providerID: kilo }]
      yield* prepare(models)
      const pending = yield* models.resolve(choice, () => Effect.succeed(rows), primary).pipe(Effect.forkScoped())
      yield* TestClock.adjust("1 second")
      expect(statuses[0]).toMatchObject({ type: "retry", attempt: 1, message: "provider.no-route" })
      yield* bus.publish(Model.Event.Updated, {})
      yield* TestClock.adjust("8 seconds")
      expect(calls).toHaveLength(0)
      rows.push(selected)
      yield* bus.publish(Model.Event.Updated, {})
      expect(yield* Fiber.join(pending)).toBe(resolved)
      expect(calls).toEqual([selected])
      yield* TestClock.adjust("1 second")
      expect(statuses.map((status) => status.type)).toEqual(["retry", "busy"])
    }).pipe(
      Effect.provide(
        runner(
          {
            resolve: () => Effect.undefined,
            resolveModel: (model, variant) => {
              expect(variant).toBe(choice.model.variant)
              calls.push(model)
              return Effect.succeed(resolved)
            },
          },
          rpc,
        ),
      ),
    )
  }),
)

it.effect("keeps the original deadline across updates, and cancellation prevents a later resolution", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      const bus = yield* Bus.Service
      const rows: Model.Info[] = [peer]
      let reads = 0
      const resolve = prepare(models).pipe(
        Effect.flatMap(() =>
          models.resolve(
            choice,
            () =>
              Effect.sync(() => {
                reads++
                return rows
              }),
            primary,
          ),
        ),
      )
      const statuses: string[] = []
      yield* bus.subscribe(SessionStatusEvent.Status).pipe(
        Stream.runForEach(({ data }) => Effect.sync(() => statuses.push(data.status.type))),
        Effect.forkScoped({ startImmediately: true }),
      )
      const pending = yield* resolve.pipe(Effect.flip, Effect.forkScoped())
      yield* TestClock.adjust("25 seconds")
      yield* bus.publish(Model.Event.Updated, {})
      yield* TestClock.adjust("5 seconds")
      expect(yield* Fiber.join(pending)).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
      const timedOutReads = reads
      yield* bus.publish(Model.Event.Updated, {})
      yield* TestClock.adjust("1 second")
      expect(reads).toBe(timedOutReads)
      const cancelled = yield* resolve.pipe(Effect.forkScoped())
      yield* TestClock.adjust("1 second")
      yield* Fiber.interrupt(cancelled)
      const interruptedReads = reads
      rows.push(selected)
      yield* bus.publish(Model.Event.Updated, {})
      yield* TestClock.adjust("30 seconds")
      expect((yield* Fiber.await(cancelled))._tag).toBe("Failure")
      expect(reads).toBe(interruptedReads)
      expect(statuses).toEqual(["retry", "busy", "retry", "busy"])
    }).pipe(
      Effect.provide(
        runner(
          {
            resolve: () => Effect.undefined,
            resolveModel: () => Effect.die("Unexpected model resolution"),
          },
          rpc,
        ),
      ),
    )
  }),
)

it.effect("adds catalog diagnostics only for no default or an unavailable selected Kilo model", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    let calls = 0
    yield* rpc.register(Definition, {
      models: (_input, context) =>
        Effect.sync(() => calls++).pipe(
          Effect.andThen(
            Effect.fail(context.error("failed", "Catalog wording can change", { kind: "http", status: 503 })),
          ),
        ),
    })
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      const missing = yield* models
        .resolve(session, () => Effect.succeed([]), { kind: "primary", agent: Agent.ID.make("build") })
        .pipe(Effect.flip)
      expect(missing).toBeInstanceOf(SessionRunnerModel.ModelNotSelectedError)
      expect(missing.message).toBe(diagnostic)
      for (const providerID of [kilo, Provider.ID.make("azure-cognitive-services")]) {
        const failure = yield* models
          .resolve({ ...session, model: { providerID, id: Model.ID.make("missing") } }, () => Effect.succeed([]), {
            kind: "primary",
            agent: Agent.ID.make("build"),
          })
          .pipe(Effect.flip)
        expect(failure).toBeInstanceOf(SessionRunnerModel.ModelUnavailableError)
        expect(failure.message).toBe(
          providerID === kilo
            ? diagnostic
            : "Model unavailable: azure-cognitive-services/missing. This provider has been deprecated; use azure/missing instead.",
        )
      }
      expect(calls).toBe(2)
    }).pipe(
      Effect.provide(
        runner({ resolve: () => Effect.undefined, resolveModel: () => Effect.die("Unexpected model resolution") }, rpc),
      ),
    )
  }),
)

it.effect("does not call the catalog RPC when default or explicit model resolution succeeds", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    let calls = 0
    yield* rpc.register(Definition, {
      models: () =>
        Effect.sync(() => {
          calls++
          return []
        }),
    })
    const model = {
      ...Model.Info.default(kilo, Model.ID.make("healthy")),
      package: "@opencode/ai/providers/openrouter",
    }
    const resolved = SessionRunnerModel.resolved(yield* ModelResolver.fromCatalogModel(model), model)
    const variants: (Model.VariantID | undefined)[] = []
    yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      expect(
        yield* models.resolve(session, () => Effect.die("Default must not sample availability"), {
          kind: "primary",
          agent: Agent.ID.make("build"),
        }),
      ).toBe(resolved)
      expect(
        yield* models.resolve(
          { ...session, model: { providerID: kilo, id: model.id, variant: Model.VariantID.make("high") } },
          () => Effect.succeed([model]),
          { kind: "primary", agent: Agent.ID.make("build") },
        ),
      ).toBe(resolved)
      expect(calls).toBe(0)
      // The default path resolves the agent's fallback model with no variant; the explicit path keeps the session's.
      expect(variants).toEqual([undefined, Model.VariantID.make("high")])
    }).pipe(
      Effect.provide(
        runner(
          {
            resolve: () => Effect.succeed(resolved),
            fallback: () => Effect.succeed(model),
            resolveModel: (selected, variant) => {
              expect(selected).toBe(model)
              variants.push(variant)
              return Effect.succeed(resolved)
            },
          },
          rpc,
        ),
      ),
    )
  }),
)

it.effect("formats typed failure data without exposing arbitrary RPC messages or malformed output", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const resolver = { resolve: () => Effect.undefined, resolveModel: () => Effect.die("Unexpected model resolution") }
    for (const kind of ["network", "schema", "http", "unauthorized"] as const) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* rpc.register(Definition, {
            models: (_input, context) =>
              Effect.fail(
                context.error("failed", "private-token https://server.test/?secret=private-param private-body", {
                  kind,
                }),
              ),
          })
          const error = yield* Effect.gen(function* () {
            const models = yield* SessionRunnerModel.Service
            return yield* models.resolve(session, () => Effect.succeed([]), {
              kind: "primary",
              agent: Agent.ID.make("build"),
            })
          }).pipe(Effect.provide(runner(resolver, rpc)), Effect.flip)
          expect(error.message).toBe(
            `Failed to load the Kilo model catalog (${kind}). Check your connection and credentials.`,
          )
        }),
      )
    }
    yield* rpc.register(
      Rpc.define({
        id: Definition.id,
        methods: {
          models: { input: Definition.methods.models.input, output: { type: "array", items: { type: "object" } } },
        },
        events: {},
      }),
      { models: () => Effect.succeed("private-body") },
    )
    const malformed = yield* rpc.call(Definition.id, "models", {}).pipe(Effect.flip)
    expect(malformed.type).toBe("rpc.invalid_output")
    const error = yield* Effect.gen(function* () {
      const models = yield* SessionRunnerModel.Service
      return yield* models.resolve(session, () => Effect.succeed([]), {
        kind: "primary",
        agent: Agent.ID.make("build"),
      })
    }).pipe(Effect.provide(runner(resolver, rpc)), Effect.flip)
    expect(error.message).toBe(`No model is available for session ${session.id}`)
  }),
)

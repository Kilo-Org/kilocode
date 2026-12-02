import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Effect, Option, Stream } from "effect"
import { ManagedAccount, managedCatalogSnapshot, type ManagedCatalogSnapshot } from "./managed"
import * as GatewayPrivacy from "./privacy"

interface Rules {
  readonly hidden: ReadonlySet<string>
  readonly chat: ReadonlySet<string>
  readonly image: ReadonlySet<string>
  readonly recommended?: string
}

// Config can add model aliases after Gateway discovery. Apply the hide policy to the final inventory too: an alias
// resolves to its catalog model before the send boundary, so the outbound id is what the policy must check.
export const KiloGatewayPolicyPlugin = define({
  id: "kilocode.gateway.policy",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Effect.serviceOption(Config.Service)
    if (Option.isNone(config)) return yield* Effect.die(new Error("Kilo Gateway requires location config"))
    const gateway = ctx.rpc(KiloGatewayRpc.Definition)
    // Whether the Kilo host injected the managed account. It is the host capability, not config-provided provider
    // settings, so a configured `kilo` provider cannot opt itself into (or out of) the managed send fence.
    const managed = Option.isSome(yield* Effect.serviceOption(ManagedAccount))
    let hide = false
    // A legacy transport lists every row through its in-memory RPC, which never reloads the provider. The managed
    // inventory arrives as a snapshot from its owner; see below.
    let legacy: Rules | undefined
    let cache:
      | { readonly snapshot: ManagedCatalogSnapshot; readonly hide: boolean; readonly rules: Rules }
      | undefined

    // Read at transform time from the snapshot the send boundary itself validates, so no catalog request happens
    // here: keeping retry and backoff in the owner is what stops a persistent failure from reloading in a loop.
    const managedRules = () => {
      if (GatewayPrivacy.dataCollection(hide) !== "deny") return undefined
      const snapshot = managedCatalogSnapshot(ctx.location)
      if (!snapshot) return undefined
      if (cache && cache.snapshot === snapshot && cache.hide === hide) return cache.rules
      // The owner filters the inventory with its published decision. Until it observes a newer one, hide whichever
      // decision hides more, so an alias can never outlive the rows it names.
      const hideTraining = hide || snapshot.hideTraining
      // The provider publishes an image row under its own id only when image generation is on and the chat catalog
      // does not already carry it; the send boundary refuses image media otherwise, so its allowlist is empty then.
      const images = snapshot.imageGeneration
        ? snapshot.images.filter((image) => !snapshot.models.some((chat) => chat.id === image.id))
        : []
      const visible = (model: { readonly mayTrainOnYourPrompts?: boolean }) =>
        GatewayPrivacy.visible(model, hideTraining)
      const rules: Rules = {
        hidden: new Set(
          [...snapshot.models, ...images].filter((model) => !visible(model)).map((model) => model.id),
        ),
        chat: new Set(snapshot.models.filter(visible).map((model) => model.id)),
        image: new Set(images.filter(visible).map((model) => model.id)),
        recommended: snapshot.models
          .filter((model) => model.recommendedIndex !== undefined)
          .sort(
            (left, right) =>
              (left.recommendedIndex ?? Number.MAX_SAFE_INTEGER) -
              (right.recommendedIndex ?? Number.MAX_SAFE_INTEGER),
          )[0]?.id,
      }
      cache = { snapshot, hide, rules }
      return rules
    }

    const reload = Effect.gen(function* () {
      const policy = yield* KiloConfigPolicy.get(config.value)
      hide = policy.hide_prompt_training_models
      if (managed) {
        // Reapply against the owner's snapshot; it alone refreshes the catalog.
        yield* ctx.model.reload()
        return
      }
      if (GatewayPrivacy.dataCollection(hide) !== "deny") {
        legacy = undefined
        yield* ctx.model.reload()
        return
      }
      const read = yield* gateway.models({}).pipe(Effect.option)
      if (Option.isNone(read)) {
        legacy = undefined
        yield* ctx.model.reload()
        return
      }
      const models = read.value
      const visible = (model: { readonly mayTrainOnYourPrompts?: boolean }) =>
        GatewayPrivacy.visible(model, hide)
      legacy = {
        hidden: new Set(models.filter((model) => !visible(model)).map((model) => model.id)),
        chat: new Set(models.filter(visible).map((model) => model.id)),
        image: new Set(),
        recommended: models.find((model) => model.recommended)?.id,
      }
      yield* ctx.model.reload()
    })
    yield* ctx.event.subscribe().pipe(
      Stream.filter((event) => event.type === "config.updated" || event.type === "provider.updated"),
      Stream.runForEach(() => reload),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* reload
    yield* ctx.model.transform((editor) => {
      const current = managed ? managedRules() : legacy
      if (!current) return
      const type = (model: { type?: string }) => model.type ?? "chat"
      const refused = (model: { id: string; modelID?: string; type?: string }) => {
        const outbound = model.modelID ?? model.id
        if (current.hidden.has(outbound)) return true
        // The managed send fence accepts only an id the account catalog publishes for its media type. An image alias
        // is no exception: the image catalog comes from the same snapshot, so an alias to a hidden training image
        // cannot stay selectable; image generation then falls back to a model the catalog does publish.
        if (!managed) return false
        return !(type(model) === "image" ? current.image : current.chat).has(outbound)
      }
      // Resolve the selection before removals: an alias can only be rejected by the catalog model it names.
      const selected = editor.default.get()
      const selectedModel = selected && editor.get(selected.providerID, selected.modelID)
      for (const model of editor.list("kilo")) {
        if (refused(model)) editor.remove("kilo", model.id)
      }
      if (selected?.providerID !== "kilo") return
      const rejected = selectedModel
        ? refused(selectedModel)
        : current.hidden.has(selected.modelID) || (managed && !current.chat.has(selected.modelID))
      if (!rejected) return
      const allowed = editor
        .list("kilo")
        .filter((model) => type(model) === "chat" && model.enabled !== false && model.status === "active")
      const replacement = allowed.find((model) => model.id === current.recommended) ?? allowed[0]
      if (replacement) editor.default.set("kilo", replacement.id)
    })
  }),
})

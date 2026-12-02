import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { define } from "@opencode/plugin/effect/plugin"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Effect, Option, Stream } from "effect"
import { ManagedAccount } from "./managed"
import * as GatewayPrivacy from "./privacy"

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
    // The final-inventory rules, re-read from the catalog the send boundary itself validates against. `undefined`
    // means the catalog is unknown (policy off, read failed), so an alias is never removed on a guess.
    let rules:
      | { readonly hidden: ReadonlySet<string>; readonly visible: ReadonlySet<string>; readonly recommended?: string }
      | undefined
    const reload = Effect.gen(function* () {
      const policy = yield* KiloConfigPolicy.get(config.value)
      const hide = policy.hide_prompt_training_models
      if (GatewayPrivacy.dataCollection(hide) !== "deny") {
        rules = undefined
        yield* ctx.model.reload()
        return
      }
      // The managed catalog arrives already filtered to its visible rows, while a legacy catalog lists every row.
      // Both let an alias be classified by the outbound id it would put on the wire.
      const read = yield* gateway.models({}).pipe(Effect.option)
      if (Option.isNone(read)) {
        rules = undefined
        yield* ctx.model.reload()
        return
      }
      const models = read.value
      rules = {
        hidden: new Set(models.filter((model) => !GatewayPrivacy.visible(model, hide)).map((model) => model.id)),
        visible: new Set(models.filter((model) => GatewayPrivacy.visible(model, hide)).map((model) => model.id)),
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
      const current = rules
      if (!current) return
      // The managed send fence only accepts a chat model in the account catalog; a legacy transport resolves its own
      // ids, so there only a catalog model hidden by the policy is removed.
      const refused = (model: { id: string; modelID?: string; type?: string }) => {
        const outbound = model.modelID ?? model.id
        if (current.hidden.has(outbound)) return true
        return managed && (model.type ?? "chat") === "chat" && !current.visible.has(outbound)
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
        : current.hidden.has(selected.modelID) || (managed && !current.visible.has(selected.modelID))
      if (!rejected) return
      const allowed = editor
        .list("kilo")
        .filter((model) => (model.type ?? "chat") === "chat" && model.enabled !== false && model.status === "active")
      const replacement = allowed.find((model) => model.id === current.recommended) ?? allowed[0]
      if (replacement) editor.default.set("kilo", replacement.id)
    })
  }),
})

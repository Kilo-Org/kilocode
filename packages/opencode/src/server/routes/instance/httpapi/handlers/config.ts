import { Config } from "@/config/config"
// kilocode_change start - preserve Kilo API default model overlay
import { recommend } from "@/kilocode/provider/catalog"
import { sessionOrganization } from "@/kilocode/permission/managed-context"
import { Auth } from "@/auth"
import { Option } from "effect"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { filterPromptTrainingModels, nonEmptyProviders } from "@/kilocode/provider/model-filter"
import { publicAccountConfig } from "@/kilocode/account/public-config"
// kilocode_change end
import { Provider } from "@/provider/provider"
import * as InstanceState from "@/effect/instance-state"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { markInstanceForDisposal } from "../lifecycle"

export const configHandlers = HttpApiBuilder.group(InstanceHttpApi, "config", (handlers) =>
  Effect.gen(function* () {
    const providerSvc = yield* Provider.Service
    const configSvc = yield* Config.Service
    const auth = yield* Auth.Service // kilocode_change

    const get = Effect.fn("ConfigHttpApi.get")(function* () {
      return publicAccountConfig(yield* configSvc.get()) // kilocode_change
    })

    const update = Effect.fn("ConfigHttpApi.update")(function* (ctx) {
      yield* configSvc.update(ctx.payload)
      yield* markInstanceForDisposal(yield* InstanceState.context)
      return publicAccountConfig(ctx.payload) // kilocode_change
    })

    // kilocode_change start
    const warnings = Effect.fn("ConfigHttpApi.warnings")(function* () {
      return yield* configSvc.warnings()
    })
    // kilocode_change end

    const providers = Effect.fn("ConfigHttpApi.providers")(function* () {
      // kilocode_change start
      const config = yield* configSvc.get()
      const providers = filterPromptTrainingModels(
        yield* providerSvc.list(),
        config.hide_prompt_training_models === true,
      )
      const defaults = Provider.defaultModelIDs(nonEmptyProviders(providers))
      // kilocode_change end

      // kilocode_change start - Fetch default model from Kilo API when the kilo provider is available.
      if (defaults[ProviderV2.ID.kilo]) {
        const info = yield* auth.get("kilo").pipe(Effect.option)
        const org = Option.isSome(info) ? yield* sessionOrganization(auth, configSvc) : undefined
        if (org !== undefined && Option.isSome(info)) {
          const model = yield* Effect.promise(() =>
            recommend(providers[ProviderV2.ID.kilo].models, config.provider?.kilo?.options, info.value, org),
          )
          if (model && providers[ProviderV2.ID.kilo]?.models[model])
            defaults[ProviderV2.ID.kilo] = ModelV2.ID.make(model)
        }
      }
      // kilocode_change end

      return {
        providers: Object.values(providers).map(Provider.toPublicInfo),
        default: defaults,
      }
    })

    return handlers
      .handle("get", get)
      .handle("update", update)
      .handle("warnings", warnings)
      .handle("providers", providers) // kilocode_change
  }),
)

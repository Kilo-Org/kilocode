import { Effect } from "effect"
import { define } from "../internal"
import { ProviderV2 } from "../../provider" // kilocode_change

export const CloudWisePlugin = define({
  id: "cloudwise",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        for (const item of evt.provider.list()) {
          if (item.provider.disabled) continue
          if (item.provider.api.type !== "aisdk") continue
          if (item.provider.api.package !== "@ai-sdk/openai-compatible") continue
          if (item.provider.api.url !== "https://api-us.cloudwise.ai/api/v1") continue
          if (item.provider.id !== ProviderV2.ID.make("cloudwise")) continue // kilocode_change
          evt.provider.update(item.provider.id, (provider) => {
            provider.name = "CloudWise MaaS"
            provider.request.headers["HTTP-Referer"] = "https://kilo.ai/"
            // kilocode_change start
            provider.request.headers["X-Title"] = "Kilo Code"
            provider.request.headers["X-Source"] = "kilo"
            // kilocode_change end
          })
        }
      }),
    )
  }),
})

import { Effect } from "effect"
import { HostedFailure, type Provider, type ProviderID } from "./types"

export interface Registry {
  readonly providers: readonly Provider[]
  readonly register: (provider: Provider) => void
  readonly get: (id: ProviderID) => Provider | undefined
  readonly require: (id: ProviderID) => Effect.Effect<Provider, HostedFailure>
}

export function create(initial: readonly Provider[] = []): Registry {
  const providers: Provider[] = []
  const byID = new Map<ProviderID, Provider>()

  const register = (provider: Provider) => {
    if (byID.has(provider.id)) throw new Error(`Duplicate session host provider: ${provider.id}`)
    providers.push(provider)
    byID.set(provider.id, provider)
  }

  const get = (id: ProviderID) => byID.get(id)

  const require = (id: ProviderID) => {
    const provider = byID.get(id)
    if (provider) return Effect.succeed(provider)
    return Effect.fail(
      new HostedFailure({
        code: "unknown_provider",
        message: `Session host provider is not registered: ${id}`,
        retryable: false,
      }),
    )
  }

  for (const provider of initial) register(provider)

  return { providers, register, get, require }
}

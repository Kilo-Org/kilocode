import type { LanguageModelV3 } from "@ai-sdk/provider"
import { APICallError } from "ai"
import { Effect } from "effect"
import type { Auth } from "@/auth"
import type { Config } from "@/config/config"
import type { ModelsDev } from "@/provider/models"
import type { Provider } from "@/provider/provider"
import {
  DEFAULT_KILO_AI_GATEWAY_URL,
  DEFAULT_KILO_API_URL,
  DEFAULT_KILO_AUTO_ROUTING_URL,
  HEADER_ORGANIZATIONID,
  KILO_AUTO_ROUTING_BASE,
  getApiKey,
  resolveKiloOpenRouterBaseUrl,
} from "@kilocode/kilo-gateway"
import { resolveKiloApiOrigin } from "@/kilocode/cloud/origin"
import {
  activeBinding,
  Current,
  matches,
  resolve,
  type PolicyState,
  type SessionPin,
} from "@/kilocode/permission/managed-context"
import type { WorkDenied } from "@/kilocode/permission/account-context-wire"
import { loopbackGateway } from "./catalog"
import { vertexOptions } from "./cloud-auth"

export type Credential = {
  local: boolean
  gateway?: { bearer?: string; organization?: string; pathOrganization?: string; trusted: boolean }
}

type Policy = Extract<PolicyState, { status: "active" | "disabled" }>

const messages = {
  byok: "This organization does not allow locally supplied inference credentials. Select a model configured for your organization and try again.",
  scope: "The organization or account changed. Select a model in the current organization and try again.",
  policy: "The organization policy is unavailable. Inference was not sent.",
  catalog:
    "This model could not be verified in the current organization catalog. Select an available model and try again.",
}

const apiOrigin = () =>
  Effect.runSync(
    Effect.try({ try: () => resolveKiloApiOrigin(), catch: () => undefined }).pipe(
      Effect.orElseSucceed(() => undefined),
    ),
  )

export class ManagedInferenceError extends APICallError {
  public readonly reason: keyof typeof messages
  public readonly denial?: WorkDenied

  constructor(reason: keyof typeof messages, denial?: WorkDenied) {
    super({
      message: denial?.message ?? messages[reason],
      url: "",
      requestBodyValues: undefined,
      statusCode: 403,
      isRetryable: false,
    })
    this.reason = reason
    this.denial = denial
  }
}

export function gatewayURL(url?: URL | null) {
  if (!url || url.username || url.password || url.search || url.hash) return false
  if (loopbackGateway(url)) return true
  if (url.origin === new URL(DEFAULT_KILO_AI_GATEWAY_URL).origin) return /^\/api\/v1(?:\/|$)/.test(url.pathname)
  return (
    (url.origin === DEFAULT_KILO_API_URL || url.origin === apiOrigin()) &&
    /^\/api\/(?:gateway\/v1|openrouter)(?:\/|$)/.test(url.pathname)
  )
}

export function gateway(
  bearer: string | undefined,
  organization: string | undefined | null,
  trusted: boolean,
  url?: URL | null,
): Credential {
  const scope = url?.pathname.match(/\/organizations(?:\/([^/]+))?(?:\/|$)/)
  return {
    local: !!bearer && !trusted,
    gateway: {
      bearer,
      organization: organization || undefined,
      pathOrganization: scope ? (scope.at(1) ?? "invalid") : undefined,
      trusted,
    },
  }
}

export function kilo(bearer: string | undefined, organization: string | undefined, url: URL | null) {
  return gateway(bearer, organization, gatewayURL(url), url)
}

export function router(bearer: string | undefined, organization: string | undefined) {
  const url = URL.parse(KILO_AUTO_ROUTING_BASE)
  return gateway(
    bearer,
    organization,
    !!url &&
      !url.username &&
      !url.password &&
      (url.origin === DEFAULT_KILO_AUTO_ROUTING_URL || url.origin === apiOrigin()),
    url,
  )
}

export function endpointCredential(url?: URL | null) {
  return !!(url?.username || url?.password || (url && [...url.searchParams.keys()].some((key) => secret.test(key))))
}

const secret =
  /(?:^|[-_])(?:key|api[-_]?key|accessToken|clientSecret|auth(?:orization)?|token|secret|credentials?|cookie|password|signature|byok)(?:$|[-_])/i

function headers(input: unknown, kilo = false) {
  if (!input || typeof input !== "object") return false
  return Object.entries(input).some(
    ([key, value]) =>
      typeof value === "string" && !!value && secret.test(key) && (!kilo || key.toLowerCase() !== "authorization"),
  )
}

function optionSecret(input: unknown, depth = 0): boolean {
  if (!input || typeof input !== "object" || depth > 4) return false
  return Object.entries(input).some(([key, value]) =>
    (secret.test(key) ||
      /^(?:apiKey|kilocodeToken|accessToken|authToken|sessionToken|accessKeyId|secretAccessKey|googleAuthOptions|roleArn|profile)$/i.test(
        key,
      )) &&
    value != null &&
    value !== false &&
    value !== ""
      ? true
      : optionSecret(value, depth + 1),
  )
}

function organization(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined
  const values = Object.entries(input).filter(([key]) => key.toLowerCase() === HEADER_ORGANIZATIONID.toLowerCase())
  const found = values.at(0)
  if (!found) return undefined
  return values.length === 1 && typeof found[1] === "string" ? found[1] : "invalid"
}

export function sdk(input: {
  id: string
  npm: string
  options: Record<string, unknown>
  advertised: readonly string[]
  env: Record<string, string | undefined>
  bundled: boolean
}): Credential {
  const opts = input.options
  const baseURL = typeof opts.baseURL === "string" ? opts.baseURL : undefined
  if (input.npm === "@kilocode/kilo-gateway") {
    const bearer = getApiKey({
      kilocodeToken: typeof opts.kilocodeToken === "string" ? opts.kilocodeToken : undefined,
      apiKey: typeof opts.apiKey === "string" ? opts.apiKey : undefined,
    })
    const url = URL.parse(resolveKiloOpenRouterBaseUrl({ baseURL, token: bearer }))
    const org =
      organization(opts.headers) ??
      (typeof opts.kilocodeOrganizationId === "string" ? opts.kilocodeOrganizationId : undefined)
    const source = gateway(bearer, org, input.id === "kilo" && gatewayURL(url), url)
    return { ...source, local: source.local || typeof opts.fetch === "function" || headers(opts.headers, !!bearer) }
  }
  const url = baseURL ? URL.parse(baseURL) : undefined
  return {
    local:
      !input.bundled ||
      typeof opts.fetch === "function" ||
      headers(opts.headers) ||
      optionSecret(opts) ||
      input.advertised.some((key) => !!input.env[key]) ||
      input.npm !== "@ai-sdk/openai-compatible" ||
      endpointCredential(url),
  }
}

export function byok(state: PolicyState) {
  return state.status === "active" && state.policy.policy.client_configuration?.disable_client_byok === true
}

export const clientByokDisabled = (auth: Auth.Interface, cfg: Config.Interface) =>
  resolve(auth, cfg).pipe(Effect.map(byok))

export function withoutClientCredentials(
  providers: Record<string, Provider.Info>,
  env: Record<string, string | undefined>,
  bundled: (npm: string) => boolean,
) {
  return Object.fromEntries(
    Object.entries(providers).flatMap(([id, provider]) => {
      // Managed Kilo dispatch uses the account lease, not editable provider options.
      if (id === "kilo") return [[id, provider]]
      const models = Object.fromEntries(
        Object.entries(provider.models).filter(([, model]) => {
          const options = {
            baseURL: model.api.url,
            ...provider.options,
            apiKey: provider.options.apiKey ?? provider.key,
            headers: { ...(provider.options.headers as Record<string, unknown> | undefined), ...model.headers },
          }
          vertexOptions(id, model.api.npm, options)
          return !sdk({
            id,
            npm: model.api.npm,
            options,
            advertised: provider.env,
            env,
            bundled: bundled(model.api.npm),
          }).local
        }),
      )
      return Object.keys(models).length ? [[id, { ...provider, models }]] : []
    }),
  )
}

export type Check = (input: {
  credential?: Credential
  headers?: unknown
  options?: unknown
  scope?: string
  binding?: SessionPin | null
  verify?: (policy: Policy) => Effect.Effect<boolean>
}) => Effect.Effect<string, ManagedInferenceError>

export const check = (auth: Auth.Interface, cfg: Config.Interface): Check =>
  Effect.fnUntraced(function* (input) {
    const state = yield* resolve(auth, cfg)
    if (state.status === "unavailable") return yield* Effect.fail(new ManagedInferenceError("policy", state.denial))
    const binding = input.binding === undefined ? yield* Current : input.binding
    if (binding !== undefined && !matches(binding, activeBinding(state))) {
      return yield* Effect.fail(
        new ManagedInferenceError("scope", {
          reason: "session_scope_changed",
          message: "The session's Kilo account or billing organization changed. Restore it or start a new session.",
        }),
      )
    }
    const scope = state.scope ?? "personal"
    if (input.scope !== undefined && scope !== input.scope)
      return yield* Effect.fail(new ManagedInferenceError("scope"))

    const { gateway: transport, local } = input.credential ?? {}
    const org = (organization(input.headers) ?? transport?.organization)?.toLowerCase()
    const path = transport?.pathOrganization?.toLowerCase()
    const member = !!transport?.bearer && state.matchesBearer?.(transport.bearer)
    if (state.status === "personal") {
      if (transport?.trusted && transport.bearer === "anonymous" && binding != null && "anonymous" in binding) {
        return yield* Effect.fail(
          new ManagedInferenceError("scope", {
            reason: "session_scope_unknown",
            message:
              "The billing scope of this session could not be verified. Start a new session to use Kilo anonymously.",
          }),
        )
      }
      if (
        (transport?.trusted &&
          (org ||
            path ||
            (!member && !!transport.bearer && transport.bearer !== "anonymous") ||
            (state.binding && !member))) ||
        (transport && !transport.trusted && member)
      )
        return yield* Effect.fail(new ManagedInferenceError("scope"))
      return scope
    }

    if (input.credential && state.locked && (!transport?.trusted || !member)) {
      return yield* Effect.fail(
        new ManagedInferenceError("scope", {
          reason: "organization_locked",
          message:
            "Inference must use the organization that restricts this account. Select one of its Kilo Gateway models.",
        }),
      )
    }
    const restriction = byok(state)
    if (restriction && (local || headers(input.headers, !!transport?.bearer) || optionSecret(input.options))) {
      return yield* Effect.fail(new ManagedInferenceError("byok"))
    }
    if (
      (transport?.trusted && (!member || org !== state.organization || (path && path !== state.organization))) ||
      (transport && !transport.trusted && member)
    ) {
      return yield* Effect.fail(new ManagedInferenceError("scope"))
    }
    if (input.verify) {
      const verified = yield* input.verify(state)
      const current = yield* resolve(auth, cfg)
      if (current.status === "unavailable")
        return yield* Effect.fail(new ManagedInferenceError("policy", current.denial))
      if (current.status === "personal" || current.stamp !== state.stamp)
        return yield* Effect.fail(new ManagedInferenceError("scope"))
      if (!verified) return yield* Effect.fail(new ManagedInferenceError("catalog"))
    }
    return scope
  })

export const verify = (models: ModelsDev.Interface, choice: string) => (policy: Policy) =>
  models.member().pipe(
    Effect.map((catalog) => {
      if (catalog.status === "managed")
        return catalog.stamp === policy.managedVersion && Object.hasOwn(catalog.models, choice)
      return (
        policy.managedVersion === undefined &&
        catalog.status === "member" &&
        catalog.scope === policy.scope &&
        Object.hasOwn(catalog.models, choice)
      )
    }),
  )

type Args = Parameters<LanguageModelV3["doGenerate"]>[0]

export function wrap(language: LanguageModelV3, before: (args: Args) => Promise<unknown>): LanguageModelV3 {
  // Keep provider-specific properties and prototypes (e.g. the GitLab workflow model).
  const generate = async (args: Args) => {
    await before(args)
    return language.doGenerate(args)
  }
  const stream = async (args: Args) => {
    await before(args)
    return language.doStream(args)
  }
  return new Proxy(language, {
    get(target, key) {
      if (key === "doGenerate") return generate
      if (key === "doStream") return stream
      return Reflect.get(target, key, target)
    },
    set(target, key, value) {
      return Reflect.set(target, key, value, target)
    },
  })
}

// Only a result returned by the existing router flow can select an unadvertised
// concrete gateway model; revalidate the router selection rather than its output.
export const routed = new WeakMap<object, { scope: string; choice: string }>()
export const selected = new WeakMap<object, string>()

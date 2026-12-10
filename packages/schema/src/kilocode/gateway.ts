export * as KiloGatewayRpc from "./gateway.js"

import { Schema } from "effect"
import { Rpc } from "../rpc.js"
import { optional } from "../schema.js"

// The `kilocode.gateway` RPC contract: the reference Kilo RPC. The Gateway plugin in packages/kilo-plugin
// registers the handlers; clients (TUI, VS Code, JetBrains) import this contract from
// `@opencode/schema/kilocode/gateway`, never from Core or the plugin.
// Standard Schemas, so the promise client of the TUI accepts the contract too.
const portable = Schema.toStandardSchemaV1
// `not_available_in_this_mode` is the typed refusal of a method that the managed (UTS) account mode does not serve.
// The shared map keeps every method's error union additive for existing clients.
const Failure = {
  unauthorized: portable(Schema.Undefined),
  failed: portable(Schema.Undefined),
  not_available_in_this_mode: portable(Schema.Undefined),
}
const OrganizationID = Schema.NullOr(Schema.String)

export const Profile = Schema.Struct({
  email: Schema.String,
  name: Schema.optional(Schema.String),
  organizations: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, role: Schema.optional(Schema.String) }),
  ),
  hasPersonalAccount: Schema.Boolean,
  /** The team that requests use now. `null` is the personal account. */
  organizationID: OrganizationID,
  /** The team's name even when it is not in `organizations`, e.g. a selection the issuer no longer offers. */
  organizationName: optional(Schema.String),
  /** The issuer context the snapshot was read from; a rejected credential needs a new sign-in. */
  contextStatus: optional(
    Schema.Literals(["available", "unavailable", "conflict", "locked_elsewhere", "credential_rejected"]),
  ),
  /** Equality token for the managed grant used for this response; omitted if unavailable. */
  accountVersion: optional(Schema.String),
})

export type Profile = typeof Profile.Type

// The account mode served by the CLI's opt-in token issuer (`KILO_CLI_TOKEN_ISSUER=uts`): the sign-in lives in the
// Linux Secret Service grant store, so it is not a Gateway credential. Additive: a client that ignores `uts` still
// reads `authenticated`, and the top-level fields keep their old shape (no organization, a placeholder `server`).
// A rate limit's retry hint is a bounded positive integer of seconds; the adapter also clamps a controller value.
const RetryAfterSeconds = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 }))

export const ManagedAuthStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("signed_out"), version: optional(Schema.Null) }),
  Schema.Struct({ state: Schema.Literal("pending") }),
  Schema.Struct({
    state: Schema.Literal("signed_in"),
    displayName: Schema.String,
    version: optional(Schema.String),
    /** A verified managed publish still owes the exact legacy Kilo row removal; retry without enrolling. */
    cleanupPending: optional(Schema.Boolean),
    /** This generation was published by a legacy Reconnect, so the client keeps the signed-in account. */
    reconnected: optional(Schema.Boolean),
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    reason: Schema.String,
    retryAfterSeconds: optional(RetryAfterSeconds),
  }),
])

export type ManagedAuthStatus = typeof ManagedAuthStatus.Type

export const AuthStatus = Schema.Struct({
  authenticated: Schema.Boolean,
  organizationID: OrganizationID,
  server: Schema.String,
  identity: Schema.optional(Schema.String),
  /** Credential method when the active token comes from a stored credential (`oauth`, `key`, or `external`). */
  method: optional(Schema.Literals(["oauth", "key", "external"])),
  /** The managed sign-in of the opt-in token issuer; absent in the legacy Gateway account mode. */
  uts: optional(ManagedAuthStatus),
  // kilocode_change(managed-account) - presence-only: an existing Kilo legacy credential row, never its value
  legacyAccount: optional(Schema.Boolean),
})

export type AuthStatus = typeof AuthStatus.Type

export const Balance = Schema.Struct({
  balance: Schema.NullOr(Schema.Number),
  isDepleted: Schema.optional(Schema.Boolean),
  /** Equality token for the managed grant used for this response; omitted if unavailable. */
  accountVersion: optional(Schema.String),
})

export type Balance = typeof Balance.Type

export const KiloPass = Schema.NullOr(
  Schema.Struct({
    currentPeriodBaseCreditsUsd: Schema.Number,
    currentPeriodUsageUsd: Schema.Number,
    currentPeriodBonusCreditsUsd: Schema.Number,
    nextBillingAt: Schema.NullOr(Schema.String),
  }),
)

export type KiloPass = typeof KiloPass.Type

export const ByokEntry = Schema.Struct({
  id: Schema.String,
  provider_id: Schema.String,
  management_source: Schema.Literals(["user", "coding_plan"]),
  is_enabled: Schema.Boolean,
})

export type ByokEntry = typeof ByokEntry.Type

export const CodingPlanSubscription = Schema.Struct({
  id: Schema.String,
  planId: Schema.String,
  planName: Schema.String,
  providerName: Schema.String,
  providerId: Schema.String,
  canQueryUsage: Schema.Boolean,
  hasInstalledByokKey: Schema.Boolean,
  status: Schema.Literals(["active", "past_due", "canceled"]),
  cancelAtPeriodEnd: Schema.Boolean,
})

export type CodingPlanSubscription = typeof CodingPlanSubscription.Type

export const CodingPlanUsage = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  fetchedAt: Schema.String,
  subscription: Schema.Struct({
    id: Schema.String,
    planName: Schema.String,
    providerId: Schema.String,
    providerName: Schema.String,
    windows: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        remainingPercent: Schema.Number,
        resetsAt: Schema.String,
        startsAt: Schema.optional(Schema.String),
        period: Schema.Struct({
          unit: Schema.Literals(["hour", "day", "week", "month"]),
          value: Schema.Number,
        }),
      }),
    ),
  }),
})

export type CodingPlanUsage = typeof CodingPlanUsage.Type

export const OrganizationMode = Schema.Struct({
  id: Schema.String,
  organization_id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  created_by: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
  config: Schema.Struct({
    roleDefinition: Schema.optional(Schema.String),
    whenToUse: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    customInstructions: Schema.optional(Schema.String),
    groups: Schema.optional(
      Schema.Array(
        Schema.Union([
          Schema.String,
          Schema.Tuple([
            Schema.String,
            Schema.Struct({
              fileRegex: Schema.optional(Schema.String),
              description: Schema.optional(Schema.String),
            }),
          ]),
        ]),
      ),
    ),
  }),
})

export type OrganizationMode = typeof OrganizationMode.Type

export const Notification = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  message: Schema.String,
  action: Schema.optional(
    Schema.Struct({
      actionText: Schema.String,
      actionURL: Schema.String,
    }),
  ),
  showIn: Schema.optional(Schema.Array(Schema.String)),
  suggestModelId: Schema.optional(Schema.String),
})

export type Notification = typeof Notification.Type

export const ImageModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
})

export type ImageModel = typeof ImageModel.Type

export const TranscriptionModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
})

export type TranscriptionModel = typeof TranscriptionModel.Type

export const AudioTranscriptionInput = Schema.Struct({
  model: Schema.String,
  input_audio: Schema.Struct({ data: Schema.String, format: Schema.String }),
  language: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  temperature: Schema.optional(Schema.Finite),
})

export type AudioTranscriptionInput = typeof AudioTranscriptionInput.Type

export const AudioTranscriptionOutput = Schema.Struct({ text: Schema.String })

export type AudioTranscriptionOutput = typeof AudioTranscriptionOutput.Type

// The wire shape of the `models.embeddings` answer. `@kilocode/gateway-core/embedding-catalog` decodes the same shape
// from the Kilo API; a logic package imports nothing from `@opencode/*` and Schema depends on no Kilo package, so
// each side keeps its definition and packages/kilo-plugin/test/gateway.test.ts checks that they stay equal.
export const EmbeddingCatalog = Schema.Struct({
  defaultModel: Schema.String,
  models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      dimension: Schema.Int.check(Schema.isGreaterThan(0)),
      scoreThreshold: Schema.Finite,
      note: Schema.optionalKey(Schema.String),
    }),
  ),
  aliases: Schema.Record(Schema.String, Schema.String),
})

export type EmbeddingCatalog = typeof EmbeddingCatalog.Type

export const ModelEntry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  recommended: Schema.optional(Schema.Boolean).annotate({
    description: "The current Gateway scope's default model, not a catalog ranking.",
  }),
  isFree: Schema.Boolean,
  recommendedIndex: Schema.optional(Schema.Number),
  hasUserByokAvailable: Schema.optional(Schema.Boolean),
  mayTrainOnYourPrompts: Schema.optional(Schema.Boolean),
  autoRouting: Schema.optional(
    Schema.Struct({
      models: Schema.Array(Schema.String),
    }),
  ),
  terminalBench: Schema.optional(
    Schema.Struct({
      overallScore: Schema.Number,
      avgAttemptCostUsd: Schema.Number,
    }),
  ),
  description: Schema.optional(Schema.String),
  reasoning: Schema.optional(Schema.Boolean),
  family: Schema.optional(Schema.String),
  aiSDKProvider: Schema.optional(Schema.String),
})

export type ModelEntry = typeof ModelEntry.Type

// Why the Kilo model catalog of the current scope failed to load. `unauthorized` and `http` carry the HTTP status when
// the Kilo API answered. `unauthenticated`: a team is selected but no Kilo credential is available.
// `organization_missing`: the account is no longer a member of the selected team. `scope_conflict`: the token is
// scoped to another team than the selected one. `personal_unavailable`: the account has no personal account and no
// team is selected.
export const CatalogFailure = Schema.Struct({
  kind: Schema.Literals([
    "unauthorized",
    "unauthenticated",
    "network",
    "schema",
    "http",
    "organization_missing",
    "scope_conflict",
    "personal_unavailable",
  ]),
  status: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(100), Schema.isLessThanOrEqualTo(599))),
}).annotate({ identifier: "KiloGateway.CatalogFailure" })

export interface CatalogFailure extends Schema.Schema.Type<typeof CatalogFailure> {}

export function catalogFailureMessage(failure: CatalogFailure) {
  const status = failure.status ? ` (HTTP ${failure.status})` : ""
  switch (failure.kind) {
    case "unauthorized":
      return `Credentials rejected${status} - sign in again`
    case "unauthenticated":
      return "Not signed in - sign in to continue"
    case "network":
      return "Couldn't reach the provider - check your connection"
    case "http":
      return `Provider error${status}`
    case "schema":
      return "Unexpected response from the provider"
    case "organization_missing":
      return "Selected team is no longer available - use /teams"
    case "scope_conflict":
      return "Selected team conflicts with the Kilo token - use /teams"
    case "personal_unavailable":
      return "No personal account - select a team with /teams"
  }
}

// The catalog state of the location. `failure` is `null` while the catalog is usable or still loading.
export const CatalogStatus = Schema.Struct({
  failure: Schema.NullOr(CatalogFailure),
}).annotate({ identifier: "KiloGateway.CatalogStatus" })

export interface CatalogStatus extends Schema.Schema.Type<typeof CatalogStatus> {}

export const SessionMetadata = Schema.Struct({
  routedModelID: Schema.optional(Schema.String),
  vercelID: Schema.optional(Schema.String),
})

export type SessionMetadata = typeof SessionMetadata.Type

// kilo_port(unattributed:session:142910b3fc8c) kilo_port(unattributed:session:5dd7101d7cc6) v1 `platform` on session
// create. A client sets this key in the session metadata on `session.create`, for example `"vscode"`,
// `"agent-manager"` or `"cli"`. Children and forks inherit it; the Gateway reads it from the root session to set
// `X-KILOCODE-FEATURE`.
export const PLATFORM_METADATA_KEY = "kilocode.platform"

// Custom auto routers (ADR 0005). The payloads are the Cloud contract, decoded by `KiloCustomRouter` in
// @kilocode/gateway-core; these methods run them in the Gateway account scope and pass them through unchanged.
// A failed Cloud request fails with `router`: the user-facing message and the Cloud error code.
const RouterFailure = {
  ...Failure,
  router: portable(Schema.Struct({ code: Schema.String, retryAt: Schema.optional(Schema.String) })),
}
const RouterTarget = Schema.Struct({
  /** Router model ID or slug, as `kilo auto router` accepts it. */
  router: Schema.String,
  /** `<provider>/<model>` of a catalog model. */
  model: Schema.String,
})
export const RouterEvalConfig = Schema.Struct({
  server: Schema.String,
  organizationID: OrganizationID,
  provider: Schema.String,
  model: Schema.String,
  /** Config for the published CLI in the eval container. Has no credentials. */
  config: Schema.Unknown,
  /** Credentials for the published CLI in the eval container. Secret. */
  auth: Schema.Unknown,
})
export type RouterEvalConfig = typeof RouterEvalConfig.Type

export const AutoModelProfile = Schema.Literals(["efficient", "frontier"]).annotate({
  identifier: "KiloGateway.AutoModelProfile",
})
export type AutoModelProfile = typeof AutoModelProfile.Type

export const AutoModelRiskLevel = Schema.Literals(["low", "medium", "high"]).annotate({
  identifier: "KiloGateway.AutoModelRiskLevel",
})
export type AutoModelRiskLevel = typeof AutoModelRiskLevel.Type

export const AutoModelTaskFit = Schema.Literals(["low", "medium", "high", "very_high"]).annotate({
  identifier: "KiloGateway.AutoModelTaskFit",
})
export type AutoModelTaskFit = typeof AutoModelTaskFit.Type

export const AutoModelPreviewInput = Schema.Struct({
  prompt: Schema.String,
  agent: optional(Schema.String),
  currentModel: optional(
    Schema.Struct({
      providerID: Schema.String,
      id: Schema.String,
      name: optional(Schema.String),
    }),
  ),
  profile: optional(AutoModelProfile),
}).annotate({ identifier: "KiloGateway.AutoModelPreviewInput" })
export interface AutoModelPreviewInput extends Schema.Schema.Type<typeof AutoModelPreviewInput> {}

export const AutoModelPreviewRisk = Schema.Struct({
  level: AutoModelRiskLevel,
  detail: optional(Schema.String),
}).annotate({ identifier: "KiloGateway.AutoModelPreviewRisk" })
export interface AutoModelPreviewRisk extends Schema.Schema.Type<typeof AutoModelPreviewRisk> {}

export const AutoModelPreviewAttributes = Schema.Struct({
  contextComplexity: Schema.NullOr(Schema.String),
  reasoningComplexity: Schema.NullOr(Schema.String),
  risk: Schema.NullOr(AutoModelPreviewRisk),
  executionMode: Schema.NullOr(Schema.String),
  toolsRequired: Schema.NullOr(Schema.Boolean),
}).annotate({ identifier: "KiloGateway.AutoModelPreviewAttributes" })
export interface AutoModelPreviewAttributes extends Schema.Schema.Type<typeof AutoModelPreviewAttributes> {}

export const AutoModelPreviewCandidate = Schema.Struct({
  modelID: Schema.String,
  modelName: Schema.String,
  estimatedCostUsd: Schema.NullOr(Schema.Finite),
  taskFit: AutoModelTaskFit,
  predicted: Schema.Boolean,
  current: optional(Schema.Boolean),
}).annotate({ identifier: "KiloGateway.AutoModelPreviewCandidate" })
export interface AutoModelPreviewCandidate extends Schema.Schema.Type<typeof AutoModelPreviewCandidate> {}

export const AutoModelPreviewRecommendation = Schema.Struct({
  suggestedProfile: AutoModelProfile,
  reason: Schema.String,
}).annotate({ identifier: "KiloGateway.AutoModelPreviewRecommendation" })
export interface AutoModelPreviewRecommendation extends Schema.Schema.Type<typeof AutoModelPreviewRecommendation> {}

export const AutoModelPreviewSelection = Schema.Struct({
  modelID: Schema.String,
  modelName: Schema.String,
  rationale: Schema.NullOr(Schema.String),
}).annotate({ identifier: "KiloGateway.AutoModelPreviewSelection" })
export interface AutoModelPreviewSelection extends Schema.Schema.Type<typeof AutoModelPreviewSelection> {}

export const AutoModelPreviewResult = Schema.Struct({
  profile: AutoModelProfile,
  task: Schema.Struct({
    category: Schema.String,
    summary: Schema.String,
  }),
  attributes: AutoModelPreviewAttributes,
  selection: Schema.NullOr(AutoModelPreviewSelection),
  candidates: Schema.Array(AutoModelPreviewCandidate),
  recommendation: Schema.NullOr(AutoModelPreviewRecommendation),
  illustrative: Schema.Boolean,
}).annotate({ identifier: "KiloGateway.AutoModelPreviewResult" })
export interface AutoModelPreviewResult extends Schema.Schema.Type<typeof AutoModelPreviewResult> {}

// The TUI, VS Code, and JetBrains clients use this contract for account/profile, balance, Kilo Pass,
// BYOK, coding plans, team modes, notifications, the catalog failure reason, media and embedding models.
export const Definition = Rpc.define({
  id: "kilocode.gateway",
  methods: {
    authStatus: {
      input: portable(Schema.Struct({})),
      output: portable(AuthStatus),
      errors: Failure,
    },
    // The managed account mode owns the grant in the OS credential store, so the generic credential removal of the
    // host cannot sign it out. Clients in that mode call this method instead (path
    // `POST /api/rpc/kilocode.gateway/auth.logout`). Legacy gateway handlers leave it out of their registration.
    "auth.logout": {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Struct({})),
      errors: Failure,
    },
    // D312: a Reconnect can publish its grant and still owe the legacy row removal. Retries only that removal and
    // returns the fresh account status; it never enrolls and is idempotent.
    "auth.retryLegacyCleanup": {
      input: portable(Schema.Struct({})),
      output: portable(AuthStatus),
      errors: Failure,
    },
    profile: {
      input: portable(Schema.Struct({})),
      output: portable(Profile),
      errors: Failure,
    },
    balance: {
      input: portable(Schema.Struct({})),
      output: portable(Balance),
      errors: Failure,
    },
    kiloPass: {
      input: portable(Schema.Struct({})),
      output: portable(KiloPass),
      errors: Failure,
    },
    byok: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(ByokEntry)),
      errors: Failure,
    },
    codingPlans: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(CodingPlanSubscription)),
      errors: Failure,
    },
    codingPlanUsage: {
      input: portable(Schema.Struct({ subscriptionID: Schema.String })),
      output: portable(CodingPlanUsage),
      errors: Failure,
    },
    "organization.set": {
      // `accountVersion` is the generation the picker showed: a concurrent switch rejects the stale choice.
      // `failed` carries `committed` when the selection was published but finishing the switch failed.
      input: portable(Schema.Struct({ organizationID: OrganizationID, accountVersion: optional(Schema.String) })),
      output: portable(Schema.Struct({})),
      errors: {
        ...Failure,
        failed: portable(
          Schema.Union([
            Schema.Undefined,
            Schema.Struct({ committed: Schema.Literal(true), accountVersion: optional(Schema.String) }),
            Schema.Struct({ reason: Schema.Literal("account_mismatch") }),
          ]),
        ),
      },
    },
    modes: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(OrganizationMode)),
      errors: Failure,
    },
    notifications: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(Notification)),
      errors: Failure,
    },
    models: {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(ModelEntry)),
      errors: { ...Failure, failed: portable(CatalogFailure) },
    },
    // The failure reason of the catalog without the models. The `catalog` event publishes each change.
    "catalog.status": {
      input: portable(Schema.Struct({})),
      output: portable(CatalogStatus),
      errors: Failure,
    },
    "models.images": {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(ImageModel)),
      errors: Failure,
    },
    "models.transcriptions": {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Array(TranscriptionModel)),
      errors: Failure,
    },
    "audio.transcriptions": {
      input: portable(AudioTranscriptionInput),
      output: portable(AudioTranscriptionOutput),
      errors: Failure,
    },
    "models.embeddings": {
      input: portable(Schema.Struct({})),
      output: portable(EmbeddingCatalog),
      errors: Failure,
    },
    "session.metadata": {
      input: portable(Schema.Struct({ sessionID: Schema.String })),
      output: portable(SessionMetadata),
      errors: Failure,
    },
    "routers.list": {
      input: portable(Schema.Struct({})),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "routers.add": {
      input: portable(RouterTarget),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "routers.remove": {
      input: portable(RouterTarget),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "routers.evalPlan": {
      input: portable(Schema.Struct({ routerID: Schema.String })),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "routers.evalCase": {
      input: portable(Schema.Struct({ routerID: Schema.String, caseID: Schema.String })),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "routers.evalConfig": {
      input: portable(Schema.Struct({ entry: Schema.Unknown })),
      output: portable(RouterEvalConfig),
      errors: RouterFailure,
    },
    "routers.evalResult": {
      input: portable(Schema.Struct({ result: Schema.Unknown })),
      output: portable(Schema.Unknown),
      errors: RouterFailure,
    },
    "autoModel.preview": {
      input: portable(AutoModelPreviewInput),
      output: portable(AutoModelPreviewResult),
      errors: Failure,
    },
  },
  events: {
    organization: { schema: portable(Schema.Struct({ organizationID: OrganizationID })) },
    /** The catalog failure reason of the location changed. */
    catalog: { schema: portable(CatalogStatus) },
  },
})

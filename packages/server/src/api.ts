import { makeDefaultApi } from "@opencode/protocol/api"
import type { HttpApi, HttpApiGroup } from "effect/http-api" // kilocode_change(managed-account) - preserve the legacy docs declaration shape
import { LocationMiddleware } from "./location"
import { FormLocationMiddleware } from "./middleware/form-location"
import { SessionLocationMiddleware } from "./middleware/session-location"

// kilocode_change start - runtime docs keep the released contract unless managed reconnect is selected
import { LegacyIntegrationGroup } from "@opencode/protocol/groups/integration"
import { Authorization } from "@opencode/protocol/middleware/authorization"
import { SchemaErrorMiddleware } from "@opencode/protocol/middleware/schema-error"
// kilocode_change end
export const Api = makeDefaultApi({
  locationMiddleware: LocationMiddleware,
  // FormLocationMiddleware contains the temporary `sessionID === "global"` MCP elicitation hack.
  // Do not use that sentinel with general session APIs.
  formLocationMiddleware: FormLocationMiddleware,
  sessionLocationMiddleware: SessionLocationMiddleware,
})

// kilocode_change start - the generated/client API is still the complete opt-in contract
type GroupsOf<A> = A extends HttpApi.HttpApi<string, infer Groups> ? Groups : never

// Explicit types keep the declaration emitter from serializing the fully expanded group union (TS7056).
type LegacyDocsGroup = HttpApiGroup.AddMiddleware<
  HttpApiGroup.AddMiddleware<
    HttpApiGroup.AddMiddleware<typeof LegacyIntegrationGroup, LocationMiddleware>,
    Authorization
  >,
  SchemaErrorMiddleware
>

export const LegacyDocsApi: HttpApi.HttpApi<"server", GroupsOf<typeof Api> | LegacyDocsGroup> = Api.add(
  LegacyIntegrationGroup.middleware(LocationMiddleware).middleware(Authorization).middleware(SchemaErrorMiddleware),
)
// kilocode_change end

import { makeDefaultApi } from "@opencode/protocol/api"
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
export const LegacyDocsApi = Api.add(
  LegacyIntegrationGroup.middleware(LocationMiddleware).middleware(Authorization).middleware(SchemaErrorMiddleware),
)
// kilocode_change end

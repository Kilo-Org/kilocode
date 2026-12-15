import type { CloudAuth } from "@/kilocode/cloud/auth"
import { AccountError, type HostedScope } from "@/kilocode/account/uts"

export function testAccount(
  token: string | ((scope: HostedScope) => string) | undefined,
  userID = "local-fixture-user",
): CloudAuth.LoadHostedAccount {
  return async () => {
    if (!token) throw new AccountError("No managed account", "inactive")
    return { userID, ingestOwner: "fixture-owner", signal: new AbortController().signal, check() {}, hold: () => () => {}, credential: async (scope) => typeof token === "function" ? token(scope) : token }
  }
}

export function testHostedEnv(worker: string, web = worker, organizationID?: string) {
  return {
    KILO_CLI_UTS_ENVIRONMENT: "development",
    CLOUD_AGENT_NEXT_BASE_URL: worker,
    KILO_WEB_APP_URL: web,
    KILO_ORG_ID: organizationID,
  }
}

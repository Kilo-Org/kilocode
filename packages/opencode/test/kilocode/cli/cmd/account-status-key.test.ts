import { expect } from "bun:test"
import { Effect } from "effect"
import { cliIt } from "../../../lib/cli-process"

const PAT = "kilo_pat_SECRETsecretSECRETsecretKW4w"

cliIt.concurrent(
  "account status shows the active KILO_API_KEY without a managed login, masked",
  ({ opencode }) =>
    Effect.gen(function* () {
      const result = yield* opencode.spawn(["account", "status"], { env: { KILO_API_KEY: PAT } })
      opencode.expectExit(result, 0)
      expect(result.stdout.trim()).toBe("Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)")
      expect(result.stdout + result.stderr).not.toContain(PAT)
    }),
  60_000,
)

cliIt.concurrent(
  "account status without KILO_API_KEY still reports no login",
  ({ opencode }) =>
    Effect.gen(function* () {
      const result = yield* opencode.spawn(["account", "status"])
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout + result.stderr).toContain("Not signed in")
    }),
  60_000,
)

cliIt.concurrent(
  "kilo auto router list refuses with KILO_API_KEY set instead of asking to sign in",
  ({ opencode }) =>
    Effect.gen(function* () {
      const result = yield* opencode.spawn(["auto", "router", "list"], { env: { KILO_API_KEY: PAT } })
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout + result.stderr).toContain("Custom auto routers need a signed-in Kilo account")
      expect(result.stdout + result.stderr).not.toContain(PAT)
    }),
  60_000,
)

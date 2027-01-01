import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { KiloPermissionPolicy } from "../src/index.js"
import { classifyCompatControl } from "@kilocode/kilo-e2e/managed-policy/compat-controls"
import {
  GA_COMPATIBILITY_CASES,
  GA_ENROLLMENT_CASES,
  GA_UPDATE_REQUIRED_MESSAGE,
  wireResponse,
} from "@kilocode/kilo-e2e/managed-policy/ga"
import {
  organizationID,
  prepareWorkspace,
  startManagedPolicyFixture,
} from "@kilocode/kilo-e2e/managed-policy/fixture"

const { createPolicyClient, decide, parse, unrestricted } = KiloPermissionPolicy

function match(input: string, pattern: string) {
  const escaped = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".")
  return new RegExp("^" + escaped + "$", process.platform === "win32" ? "si" : "s").test(input.replaceAll("\\", "/"))
}

function layout(dir: string) {
  const root = join(dir, "project")
  const workspace = join(root, "workspace")
  prepareWorkspace(workspace, root)
  return { home: join(dir, "home"), root, workspace }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "kilo-gateway-ga-"))
  const paths = layout(dir)
  const fixture = startManagedPolicyFixture({ home: paths.home, workspace: paths.workspace })
  return {
    fixture,
    dispose() {
      fixture.stop()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

async function issueToken(fixture: ReturnType<typeof startManagedPolicyFixture>) {
  const issuer = fixture.env.KILO_CLI_UTS_DEV_ISSUER
  const device = (await fetch(`${issuer}/device_authorization`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ org: organizationID }),
  }).then((response) => response.json())) as { device_code: string }
  const token = (await fetch(`${issuer}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
    }),
  }).then((response) => response.json())) as { access_token: string }
  return token.access_token
}

function scopeFor(fixture: ReturnType<typeof startManagedPolicyFixture>, token: string) {
  return {
    origin: fixture.serverBase,
    organization: organizationID,
    account: "fixture-account",
    token,
    os: "linux",
  } satisfies KiloPermissionPolicy.PolicyScope
}

function compat(id: string) {
  const entry = GA_COMPATIBILITY_CASES.find((item) => item.id === id)
  if (!entry) throw new Error(`Missing compatibility case: ${id}`)
  return entry
}

function enrollment(id: string) {
  const entry = GA_ENROLLMENT_CASES.find((item) => item.id === id)
  if (!entry) throw new Error(`Missing enrollment case: ${id}`)
  return entry
}

function parsed(
  result: KiloPermissionPolicy.PolicyResult,
): KiloPermissionPolicy.MemberPolicy {
  if (result.status !== "ok") throw new Error(`Expected an ok policy result, got ${result.status}`)
  return result.entry.policy
}

describe("GA and compatibility regressions with the real policy client", () => {
  test("neutral access for unassigned members and pre-fix managed response stay distinct", async () => {
    const { fixture, dispose } = setup()
    try {
      const sso = enrollment("GA-01-sso-selection")
      fixture.setEnrollment(sso.initial)
      const mutation = sso.steps.find((step) => step.mutation)?.mutation
      if (!mutation) throw new Error("Missing SSO mutation")
      fixture.applyGaMutation(mutation)
      const token = await issueToken(fixture)
      const scope = scopeFor(fixture, token)

      const neutral = parsed(await createPolicyClient().get(scope))
      expect(neutral.managed).toBe(false)
      expect(unrestricted(neutral)).toBe(true)
      expect(decide(neutral, { tool: "read" }, match)).toBeUndefined()

      fixture.setCompatibilityResponse("pre-fix-unassigned-managed-empty")
      const prefix = parsed(await createPolicyClient().get(scope))
      expect(prefix.managed).toBe(true)
      expect(unrestricted(prefix)).toBe(true)
      expect(prefix.policy).toEqual({})

      fixture.setCompatibilityResponse("neutral-unassigned-v1")
      const fixed = parsed(await createPolicyClient().get(scope))
      expect(fixed.managed).toBe(false)
      expect(parse(wireResponse("pre-fix-unassigned-managed-empty").body)).toMatchObject({ managed: true })
      expect(parse(wireResponse("neutral-unassigned-v1").body)).toMatchObject({ managed: false })
      expect(classifyCompatControl("v1-7.9.0", "pre-fix-unassigned-managed-empty")).toEqual({
        outcome: "update-required",
        message: GA_UPDATE_REQUIRED_MESSAGE,
      })
    } finally {
      dispose()
    }
  })

  test("strict managed failures and future versions fail closed without neutralizing", async () => {
    const { fixture, dispose } = setup()
    try {
      const token = await issueToken(fixture)
      const scope = scopeFor(fixture, token)
      for (const id of ["COMPAT-03-strict-managed-failure", "COMPAT-06-future-version", "COMPAT-07-upgrade-without-cache-deletion"]) {
        const entry = compat(id)
        for (const step of entry.steps) {
          if (step.response === "outage") continue
          if (step.expect.current.outcome !== "unavailable") continue
          if (!step.expect.current.reason) continue
          if (step.cache?.kind === "seeded") continue
          fixture.setCompatibilityResponse(step.response)
          const result = await createPolicyClient().get(scope)
          expect(result.status).toBe("unavailable")
          if (result.status === "unavailable") expect(step.expect.current.reason).toBe(result.reason)
        }
      }
    } finally {
      dispose()
    }
  })

  test("outage recovery serves fresh cache, refuses expired cache, then recovers", async () => {
    const { fixture, dispose } = setup()
    try {
      const token = await issueToken(fixture)
      const scope = scopeFor(fixture, token)
      const entry = compat("COMPAT-04-outage-recovery")
      const [fetchStep, freshStep, expiredStep, recoveryStep] = entry.steps
      if (!fetchStep || !freshStep || !expiredStep || !recoveryStep) throw new Error("Missing outage steps")
      let clock = 1_000_000
      const client = createPolicyClient({ now: () => clock })

      fixture.setCompatibilityResponse("managed-v2-read-deny")
      const first = parsed(await client.get(scope))
      const firstDecision = fetchStep.expect.current.decision
      if (!firstDecision) throw new Error("Missing fetch decision")
      expect(decide(first, { tool: firstDecision.tool }, match)).toBe(firstDecision.effect)

      clock += 60_000
      fixture.setCompatibilityResponse("outage")
      const fresh = parsed(await client.get(scope))
      const freshDecision = freshStep.expect.current.decision
      if (!freshDecision) throw new Error("Missing fresh-cache decision")
      expect(decide(fresh, { tool: freshDecision.tool }, match)).toBe(freshDecision.effect)
      expect(fixture.policyFetches()).toEqual([1])

      clock += 400_000
      const expired = await client.get(scope)
      expect(expired.status).toBe("unavailable")
      if (expired.status === "unavailable") expect(expiredStep.expect.current.reason).toBe(expired.reason)

      fixture.setCompatibilityResponse("managed-v2-read-deny")
      const recovered = parsed(await client.get(scope))
      const recoveryDecision = recoveryStep.expect.current.decision
      if (!recoveryDecision) throw new Error("Missing recovery decision")
      expect(decide(recovered, { tool: recoveryDecision.tool }, match)).toBe(recoveryDecision.effect)
    } finally {
      dispose()
    }
  })

  test("mid-approval policy edits replace the pending decision after refresh", async () => {
    const { fixture, dispose } = setup()
    try {
      const token = await issueToken(fixture)
      const scope = scopeFor(fixture, token)
      const entry = compat("COMPAT-05-mid-approval-edit")
      const client = createPolicyClient()
      const [first, second] = entry.steps
      if (!first || !second) throw new Error("Missing mid-approval steps")

      fixture.setCompatibilityResponse(first.response === "outage" ? "outage" : first.response)
      const pending = parsed(await client.get(scope))
      const firstDecision = first.expect.current.decision
      if (!firstDecision) throw new Error("Missing initial decision")
      expect(decide(pending, { tool: firstDecision.tool }, match)).toBe(firstDecision.effect)

      fixture.setCompatibilityResponse(second.response === "outage" ? "outage" : second.response)
      const refreshed = parsed(await client.get(scope, undefined, true))
      const secondDecision = second.expect.current.decision
      if (!secondDecision) throw new Error("Missing refreshed decision")
      expect(decide(refreshed, { tool: secondDecision.tool }, match)).toBe(secondDecision.effect)
    } finally {
      dispose()
    }
  })

  test("upgrade without cache deletion ignores retained managed v1 cache and validators", async () => {
    const { fixture, dispose } = setup()
    try {
      const token = await issueToken(fixture)
      const scope = scopeFor(fixture, token)
      const entry = compat("COMPAT-07-upgrade-without-cache-deletion")
      const [, upgradeStep, neutralStep] = entry.steps
      if (!upgradeStep || !neutralStep) throw new Error("Missing upgrade steps")
      const seen: (string | null)[] = []
      let clock = 1_000_000
      let saved: unknown = {
        policy: wireResponse("managed-v1").body,
        etag: '"wire-managed-v1"',
        validatedAt: clock - 1_000,
      }
      const storage = {
        async read() {
          return saved
        },
        async write(_key: string, entry: unknown) {
          saved = entry
        },
      }
      fixture.setCompatibilityResponse(upgradeStep.response === "outage" ? "outage" : upgradeStep.response)
      const client = createPolicyClient({
        storage,
        now: () => clock,
        fetch: async (url, init) => {
          seen.push(new Headers(init.headers).get("if-none-match"))
          return fetch(url, init)
        },
      })
      const upgraded = parsed(await client.get(scope))
      const decision = upgradeStep.expect.current.decision
      if (!decision) throw new Error("Missing upgrade decision")
      expect(decide(upgraded, { tool: decision.tool }, match)).toBe(decision.effect)
      expect(seen[0]).toBeNull()

      const neutralEntry = wireResponse("neutral-unassigned-v1")
      saved = { policy: parse(neutralEntry.body), etag: neutralEntry.etag, validatedAt: clock }
      fixture.setCompatibilityResponse(neutralStep.response === "outage" ? "outage" : neutralStep.response)
      const retained = createPolicyClient({
        storage,
        now: () => clock,
        fetch: async () => {
          throw new Error("Expected a retained neutral schema v1 entry to be served without a fetch")
        },
      })
      const result = parsed(await retained.get(scope))
      expect(result.managed).toBe(false)
      expect(unrestricted(result)).toBe(true)
    } finally {
      dispose()
    }
  })
})

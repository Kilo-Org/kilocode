import { afterEach, describe, expect, test } from "bun:test"
import {
  allowedDeviation,
  assertNoProhibitedEnv,
  assertProductionEquivalent,
  classifyEvidence,
  declaredDeviations,
  developmentEndpoints,
  findProhibitedEnv,
  LifecycleContractError,
  parseConnection,
  REQUIRED_MARKS,
  type LifecycleEvidence,
} from "../src/managed-policy/lifecycle"

const SHA = "a".repeat(64)
const DIGEST = "b".repeat(64)

function raw(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    instanceId: "iso-1",
    origins: {
      web: "http://localhost:3100",
      aiGateway: "http://localhost:3110",
      uts: "http://localhost:3200",
      eventService: "http://localhost:3209",
      sessionIngest: "http://localhost:3221",
      mailgun: "http://localhost:3299",
    },
    deviations: ["loopback-endpoints-only"],
    extra: "kept",
    ...overrides,
  }
}

function evidence(overrides: Partial<LifecycleEvidence> = {}): LifecycleEvidence {
  return {
    version: 1,
    flow: "tui.lifecycle",
    fidelity: "production-equivalent",
    recordedAt: "2027-01-01T00:00:00.000Z",
    target: "linux-x64",
    artifact: { distribution: true, sha256Before: SHA, sha256After: SHA, unchanged: true },
    connection: { instanceId: "iso-1", originNames: ["aiGateway", "uts", "web"], fixtureEnvAbsent: true },
    environment: { keys: ["KILO_API_URL", "PATH"], fixtureKeysPresent: [] },
    daemon: {
      started: true,
      reused: false,
      healthy: true,
      url: "http://localhost:4097",
      pid: 1234,
      sessionsBefore: 0,
      sessionsAfter: 1,
      attached: true,
      stopped: true,
      runningAfterStop: false,
    },
    auth: {
      flow: "local-uts-device",
      issuer: "http://localhost:3200",
      email: "tui@example.test",
      completed: true,
      emailCodeSource: "command",
    },
    terminal: {
      cols: 100,
      rows: 40,
      frames: 12,
      resizeEvents: 1,
      marks: [...REQUIRED_MARKS],
      finalDigest: DIGEST,
      replayable: true,
      cancellation: "double-escape interrupted the slow deterministic response before SIGINT exit",
    },
    deviations: [
      { id: "loopback-development-endpoints", justification: "Isolated environment uses loopback HTTP." },
      { id: "isolated:loopback-endpoints-only", justification: "Declared by the isolated environment connection." },
    ],
    recording: { events: 30, digest: DIGEST },
    ...overrides,
  }
}

describe("isolated connection contract", () => {
  test("validates loopback origins and keeps descriptor data", () => {
    const connection = parseConnection(raw())
    expect(connection.instanceId).toBe("iso-1")
    expect(connection.origins.uts).toBe("http://localhost:3200")
    expect(connection.deviations).toEqual(["loopback-endpoints-only"])
  })

  test("rejects non-loopback, credentialed, and non-http origins", () => {
    expect(() => parseConnection(raw({ origins: { ...raw().origins, web: "https://app.kilo.ai" } }))).toThrow(
      LifecycleContractError,
    )
    expect(() =>
      parseConnection(raw({ origins: { ...raw().origins, uts: "http://user:pass@localhost:3200" } })),
    ).toThrow(LifecycleContractError)
    expect(() => parseConnection(raw({ origins: { ...raw().origins, web: "http://localhost:3100/path" } }))).toThrow(
      LifecycleContractError,
    )
  })

  test("rejects missing required origins and wrong versions", () => {
    const missing = raw()
    delete (missing.origins as Record<string, string>).sessionIngest
    expect(() => parseConnection(missing)).toThrow(/missing required origin: sessionIngest/)
    expect(() => parseConnection(raw({ version: 2 }))).toThrow(LifecycleContractError)
  })

  test("derives only documented development endpoints", () => {
    const env = developmentEndpoints(parseConnection(raw()))
    expect(env).toEqual({
      KILO_CLI_UTS_ENVIRONMENT: "development",
      KILO_CLI_UTS_DEV_ISSUER: "http://localhost:3200",
      KILO_CLI_UTS_DEV_PROFILE: "http://localhost:3100/api/profile",
      KILO_CLI_UTS_DEV_GATEWAY: "http://localhost:3110/api/v1",
      KILO_API_URL: "http://localhost:3100",
      KILO_EVENT_SERVICE_URL: "http://localhost:3209",
      KILO_SESSION_INGEST_URL: "http://localhost:3221",
    })
    expect(findProhibitedEnv(env)).toEqual([])
  })
})

describe("fixture environment rejection", () => {
  test("rejects prohibited and test-prefixed keys", () => {
    expect(
      findProhibitedEnv({
        KILO_NO_DAEMON: "1",
        KILO_TEST_HOME: "/tmp/x",
        KILO_E2E_LLM_URL: "http://localhost:1",
        KILO_AUTH_CONTENT: "{}",
        KILO_TEST_DAEMON_EPHEMERAL_PORT: "1",
        KILO_DISABLE_MODELS_FETCH: "1",
      }),
    ).toEqual([
      "KILO_AUTH_CONTENT",
      "KILO_DISABLE_MODELS_FETCH",
      "KILO_E2E_LLM_URL",
      "KILO_NO_DAEMON",
      "KILO_TEST_DAEMON_EPHEMERAL_PORT",
      "KILO_TEST_HOME",
    ])
    expect(() => assertNoProhibitedEnv({ KILO_TEST_HOME: "/tmp/x" })).toThrow(LifecycleContractError)
    expect(() => assertNoProhibitedEnv({ KILO_API_URL: "http://localhost:3100" })).not.toThrow()
  })
})

describe("lifecycle evidence and fidelity", () => {
  test("declares deviations and only allows known declarations", () => {
    const connection = parseConnection(raw())
    const deviations = declaredDeviations(connection)
    const ids = deviations.map((row) => row.id)
    expect(ids).toContain("loopback-development-endpoints")
    expect(ids).toContain("local-mail-sink-email-code")
    expect(ids).toContain("isolated:loopback-endpoints-only")
    expect(ids.every(allowedDeviation)).toBe(true)
    expect(allowedDeviation("fixture-model-shortcut")).toBe(false)
  })

  test("accepts a complete production-equivalent evidence document", () => {
    const classified = classifyEvidence(evidence())
    expect(classified.fidelity).toBe("production-equivalent")
  })

  test("fails closed for fixture environment, undeclared deviations, and missing lifecycle proof", () => {
    const checks: Array<[string, LifecycleEvidence]> = [
      [
        "fixture env",
        evidence({
          environment: { keys: ["KILO_TEST_HOME"], fixtureKeysPresent: ["KILO_TEST_HOME"] },
          connection: { instanceId: "iso-1", originNames: ["web"], fixtureEnvAbsent: false },
        }),
      ],
      [
        "undeclared deviation",
        evidence({ deviations: [{ id: "fixture-model-shortcut", justification: "Reuses a fixture model." }] }),
      ],
      ["missing mark", evidence({ terminal: { ...evidence().terminal, marks: ["daemon-attached"] } })],
      ["daemon not attached", evidence({ daemon: { ...evidence().daemon, sessionsAfter: 0, attached: false } })],
      [
        "artifact changed",
        evidence({ artifact: { ...evidence().artifact, sha256After: "c".repeat(64), unchanged: false } }),
      ],
      ["no resize", evidence({ terminal: { ...evidence().terminal, resizeEvents: 0 } })],
      ["not replayable", evidence({ terminal: { ...evidence().terminal, replayable: false } })],
      ["auth incomplete", evidence({ auth: { ...evidence().auth, completed: false } })],
      ["daemon reused", evidence({ daemon: { ...evidence().daemon, reused: true } })],
    ]
    for (const [label, doc] of checks) {
      expect(() => classifyEvidence(doc), label).toThrow(LifecycleContractError)
      expect(() => assertProductionEquivalent(doc), label).toThrow(LifecycleContractError)
    }
  })

  test("rejects secret material in evidence", () => {
    const doc = evidence({
      auth: {
        flow: "local-uts-device",
        issuer: "http://localhost:3200",
        email: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
        completed: true,
        emailCodeSource: "command",
      },
    })
    expect(() => classifyEvidence(doc)).toThrow(/secret/)
  })

  test("allows boundary-fixture evidence without production claims", () => {
    const doc = evidence({
      fidelity: "boundary-fixture",
      artifact: { distribution: false, sha256Before: SHA, sha256After: SHA, unchanged: true },
      daemon: { ...evidence().daemon, attached: false, sessionsAfter: 0 },
      terminal: { ...evidence().terminal, marks: [], resizeEvents: 0, replayable: false },
    })
    expect(classifyEvidence(doc).fidelity).toBe("boundary-fixture")
  })
})

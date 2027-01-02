import {
  GA_UPDATE_REQUIRED_MESSAGE,
  type GaCompatExpectation,
  type GaCompatibilityCase,
  type GaCompatStep,
} from "./types"

const oldRefuses: GaCompatExpectation = { outcome: "update-required", message: GA_UPDATE_REQUIRED_MESSAGE }
const oldNeutral: GaCompatExpectation = { outcome: "neutral" }
const oldManaged: GaCompatExpectation = { outcome: "managed", empty: false }
const oldUnavailable: GaCompatExpectation = { outcome: "unavailable", reason: "transport" }

const bothRefuse = { "v1-7.9.0": oldRefuses, "v2-prefix": oldRefuses } as const
const bothNeutral = { "v1-7.9.0": oldNeutral, "v2-prefix": oldNeutral } as const
const bothManaged = { "v1-7.9.0": oldManaged, "v2-prefix": oldManaged } as const

function step(
  id: string,
  title: string,
  value: Omit<GaCompatStep, "id" | "title">,
): GaCompatStep {
  return { id, title, ...value }
}

export const GA_COMPATIBILITY_CASES: GaCompatibilityCase[] = [
  {
    id: "COMPAT-01-old-client-refusal",
    title: "Schema-1-only readers refuse the pre-fix managed response with update-required",
    group: "COMPAT",
    category: "old-client-refusal",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-01-step-1", "The pre-fix response for an unassigned member is managed schema v2", {
        response: "pre-fix-unassigned-managed-empty",
        expect: {
          current: { outcome: "managed", empty: true },
          controls: bothRefuse,
        },
      }),
    ],
  },
  {
    id: "COMPAT-02-neutral-unassigned",
    title: "Neutral schema v1 grants unassigned members access without an upgrade prompt",
    group: "COMPAT",
    category: "neutral-access",
    executionModes: ["fixture", "cloud-api"],
    steps: [
      step("COMPAT-02-step-1", "The fixed neutral response is accepted by current and schema-1-only readers", {
        response: "neutral-unassigned-v1",
        expect: {
          current: { outcome: "neutral" },
          controls: bothNeutral,
        },
      }),
    ],
  },
  {
    id: "COMPAT-03-strict-managed-failure",
    title: "Strict managed failures never downgrade to neutral access",
    group: "COMPAT",
    category: "strict-managed-failure",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-03-step-1", "An invalid managed envelope fails closed", {
        response: "invalid-envelope",
        expect: {
          current: { outcome: "unavailable", reason: "invalid-response" },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-03-step-2", "A response for another organization fails closed", {
        response: "wrong-organization",
        expect: {
          current: { outcome: "unavailable", reason: "invalid-response" },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-03-step-3", "A missing or invalid attachment fails closed through the transport failure", {
        response: "missing-attachment",
        expect: {
          current: { outcome: "unavailable", reason: "transport" },
          controls: { "v1-7.9.0": oldUnavailable, "v2-prefix": oldUnavailable },
        },
      }),
    ],
  },
  {
    id: "COMPAT-04-outage-recovery",
    title: "Fresh policies survive a service outage and expired policies recover after it",
    group: "COMPAT",
    category: "outage-recovery",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-04-step-1", "A managed policy is fetched before the outage", {
        response: "managed-v2-read-deny",
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "read", effect: "deny" } },
        },
      }),
      step("COMPAT-04-step-2", "A fresh cached policy keeps serving during the service outage", {
        response: "outage",
        cache: { kind: "seeded", response: "managed-v2-read-deny", ageSeconds: 60 },
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "read", effect: "deny" } },
        },
      }),
      step("COMPAT-04-step-3", "An expired cache during the outage fails closed as unavailable", {
        response: "outage",
        cache: { kind: "seeded", response: "managed-v2-read-deny", ageSeconds: 400, expired: true },
        expect: {
          current: { outcome: "unavailable", reason: "transport" },
        },
      }),
      step("COMPAT-04-step-4", "A valid response after recovery restores managed enforcement", {
        response: "managed-v2-read-deny",
        cache: { kind: "seeded", response: "managed-v2-read-deny", ageSeconds: 400, expired: true },
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "read", effect: "deny" } },
        },
      }),
    ],
  },
  {
    id: "COMPAT-05-mid-approval-edit",
    title: "A policy revision delivered while approval is pending rejects the pending action",
    group: "COMPAT",
    category: "mid-approval-edit",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-05-step-1", "The pending approval is evaluated under the asking revision", {
        response: "managed-v2-shell-ask",
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "bash", effect: "ask" } },
        },
      }),
      step("COMPAT-05-step-2", "Refreshing mid-approval receives the denying revision", {
        response: "managed-v2-shell-deny",
        refresh: true,
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "bash", effect: "deny" } },
        },
      }),
    ],
  },
  {
    id: "COMPAT-06-future-version",
    title: "Future schema and layer versions refuse managed work as update-required",
    group: "COMPAT",
    category: "future-version",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-06-step-1", "A future envelope schema version is refused", {
        response: "future-version",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-06-step-2", "A future layer schema version is refused", {
        response: "future-layer",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-06-step-3", "Mixed known and future layer versions are refused", {
        response: "mixed-layer-version",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothRefuse,
        },
      }),
    ],
  },
  {
    id: "COMPAT-07-upgrade-without-cache-deletion",
    title: "Upgraded readers refuse retained managed schema v1 cache without deleting the cache",
    group: "COMPAT",
    category: "upgrade-without-cache-deletion",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-07-step-1", "Schema-1-only readers accept managed schema v1 while current readers refuse it", {
        response: "managed-v1",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothManaged,
        },
      }),
      step("COMPAT-07-step-2", "An upgraded reader ignores the retained managed v1 entry and validator and fetches the v2 reply", {
        response: "managed-v2-read-deny",
        cache: { kind: "seeded", response: "managed-v1", ageSeconds: 1 },
        expect: {
          current: { outcome: "managed", empty: false, decision: { tool: "read", effect: "deny" } },
        },
      }),
      step("COMPAT-07-step-3", "A retained neutral schema v1 entry remains accepted without cache deletion", {
        response: "neutral-unassigned-v1",
        cache: { kind: "seeded", response: "neutral-unassigned-v1", ageSeconds: 1 },
        expect: {
          current: { outcome: "neutral" },
          controls: bothNeutral,
        },
      }),
    ],
  },
  {
    id: "COMPAT-08-prefix-v2-control",
    title: "Pre-fix v2 schema-1-only controls match shipped v1 7.9.0 outcomes",
    group: "COMPAT",
    category: "prefix-v2-control",
    executionModes: ["fixture"],
    steps: [
      step("COMPAT-08-step-1", "Both controls refuse the pre-fix managed response", {
        response: "pre-fix-unassigned-managed-empty",
        expect: {
          current: { outcome: "managed", empty: true },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-08-step-2", "Both controls accept the neutral schema v1 response", {
        response: "neutral-unassigned-v1",
        expect: {
          current: { outcome: "neutral" },
          controls: bothNeutral,
        },
      }),
      step("COMPAT-08-step-3", "Both controls refuse a future schema version", {
        response: "future-version",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothRefuse,
        },
      }),
      step("COMPAT-08-step-4", "Both controls accept managed schema v1 while the current reader refuses it", {
        response: "managed-v1",
        expect: {
          current: { outcome: "unavailable", reason: "unsupported-version" },
          controls: bothManaged,
        },
      }),
    ],
  },
]

export function gaCompatibilityCatalog(): GaCompatibilityCase[] {
  return GA_COMPATIBILITY_CASES.map((entry) => structuredClone(entry))
}

export function gaCompatibilityCategories(cases: readonly GaCompatibilityCase[] = GA_COMPATIBILITY_CASES) {
  return [...new Set(cases.map((entry) => entry.category))]
}

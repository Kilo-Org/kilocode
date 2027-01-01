import type {
  GaCloudState,
  GaEnrollmentCase,
  GaEnrollmentClientObservation,
  GaEnrollmentStep,
  GaOrgKey,
  GaPolicyObservation,
  GaProfileObservation,
} from "./types"

const primary = (managed: boolean) => ({ id: "primary" as const, managed })

function profile(
  organizations: GaProfileObservation["organizations"],
  locked: GaOrgKey | null = null,
  status: GaProfileObservation["status"] = "available",
): GaProfileObservation {
  return { status, organizations, lockedOrganizationId: locked }
}

function neutral(revalidate?: "304" | "200"): GaPolicyObservation {
  return { status: 200, schemaVersion: 1, managed: false, empty: true, ...(revalidate ? { revalidate } : {}) }
}

function managed(empty: boolean, revalidate?: "304" | "200"): GaPolicyObservation {
  return { status: 200, schemaVersion: 2, managed: true, empty, ...(revalidate ? { revalidate } : {}) }
}

const clientNeutral: GaEnrollmentClientObservation = { outcome: "neutral" }
const clientManaged = (empty: boolean): GaEnrollmentClientObservation => ({ outcome: "managed", empty })
const clientLocked: GaEnrollmentClientObservation = { outcome: "fail-closed", reason: "locked_elsewhere" }

function enrollment(partial: Partial<GaCloudState> = {}): GaCloudState {
  return {
    organization: "primary",
    plan: "enterprise",
    gate: "enabled",
    policies: [],
    memberGroups: [],
    revision: 1,
    ...partial,
  }
}

function step(
  id: string,
  title: string,
  expect: GaEnrollmentStep["expect"],
  extra: Pick<GaEnrollmentStep, "mutation" | "tokenOrganization"> = {},
): GaEnrollmentStep {
  return { id, title, expect, ...extra }
}

export const GA_ENROLLMENT_CASES: GaEnrollmentCase[] = [
  {
    id: "GA-01-sso-selection",
    title: "SSO selection of an Enterprise organization leaves an unassigned member neutral",
    group: "GA",
    category: "sso-selection",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({ plan: "team" }),
    steps: [
      step(
        "GA-01-step-1",
        "Selecting the Enterprise organization reports an unassigned unlock member as neutral",
        { profile: profile([primary(false)]), policy: neutral(), client: clientNeutral },
        { mutation: { op: "select-sso", organization: "primary", plan: "enterprise" } },
      ),
    ],
  },
  {
    id: "GA-02-unlinked-drafts",
    title: "Unlinked policy drafts do not enroll members or change the member response",
    group: "GA",
    category: "unlinked-drafts",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment(),
    steps: [
      step(
        "GA-02-step-1",
        "A newly created unlinked agent permissions draft remains neutral",
        { profile: profile([primary(false)]), policy: neutral(), client: clientNeutral },
        {
          mutation: {
            op: "draft",
            id: "agent-draft",
            kind: "agent_permissions",
            document: { tools: { read: "deny" } },
          },
        },
      ),
      step(
        "GA-02-step-2",
        "An unlinked lock draft remains neutral",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        {
          mutation: {
            op: "draft",
            id: "lock-draft",
            kind: "client_configuration",
            document: {},
            restrictToOrganization: true,
          },
        },
      ),
    ],
  },
  {
    id: "GA-03-default-targeting",
    title: "Default policy targeting enrolls members and delivers managed schema v2",
    group: "GA",
    category: "default-targeting",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment(),
    steps: [
      step(
        "GA-03-step-1",
        "A draft assigned to the default target before linking stays neutral",
        { profile: profile([primary(false)]), policy: neutral(), client: clientNeutral },
        {
          mutation: {
            op: "draft",
            id: "default-policy",
            kind: "agent_permissions",
            document: { tools: { bash: "deny" } },
          },
        },
      ),
      step(
        "GA-03-step-2",
        "Linking the draft to the default target enrolls the member",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "attach", id: "default-policy", target: "default" } },
      ),
    ],
  },
  {
    id: "GA-04-group-targeting",
    title: "Group-targeted assignments enroll only members of that group",
    group: "GA",
    category: "group-targeting",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment(),
    steps: [
      step(
        "GA-04-step-1",
        "A group policy draft is not applicable before being linked",
        { profile: profile([primary(false)]), policy: neutral(), client: clientNeutral },
        {
          mutation: {
            op: "draft",
            id: "group-policy",
            kind: "agent_permissions",
            document: { tools: { webfetch: "ask" } },
          },
        },
      ),
      step(
        "GA-04-step-2",
        "Linking the policy to a group the member has not joined stays neutral",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        { mutation: { op: "attach", id: "group-policy", target: "member-group" } },
      ),
      step(
        "GA-04-step-3",
        "Joining the targeted group enrolls the member",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "join-group", group: "member" } },
      ),
    ],
  },
  {
    id: "GA-05-first-attach",
    title: "First attachment moves a neutral member to managed schema v2 and rotates validators",
    group: "GA",
    category: "first-attach",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({
      policies: [
        {
          id: "first-policy",
          kind: "agent_permissions",
          document: { tools: { read: "deny" } },
          linked: "unlinked",
        },
      ],
    }),
    steps: [
      step("GA-05-step-1", "The neutral reply carries a strong validator before the first attach", {
        profile: profile([primary(false)]),
        policy: neutral(),
        client: clientNeutral,
      }),
      step(
        "GA-05-step-2",
        "First attach delivers managed schema v2 and invalidates the neutral validator",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "attach", id: "first-policy", target: "default" } },
      ),
      step("GA-05-step-3", "A later revalidation uses the exact new managed validator", {
        profile: profile([primary(true)]),
        policy: managed(false, "304"),
        client: clientManaged(false),
      }),
    ],
  },
  {
    id: "GA-06-last-removal",
    title: "Removing the last applicable assignment returns the member to neutral",
    group: "GA",
    category: "last-removal",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({
      policies: [
        {
          id: "default-policy",
          kind: "agent_permissions",
          document: { tools: { bash: "deny" } },
          linked: "default",
        },
        {
          id: "group-policy",
          kind: "agent_permissions",
          document: { tools: { read: "deny" } },
          linked: "member-group",
        },
      ],
      memberGroups: ["member"],
    }),
    steps: [
      step("GA-06-step-1", "Both applicable links begin enrolled", {
        profile: profile([primary(true)]),
        policy: managed(false),
        client: clientManaged(false),
      }),
      step(
        "GA-06-step-2",
        "Removing the default link keeps the member managed through the group link",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "detach", id: "default-policy" } },
      ),
      step(
        "GA-06-step-3",
        "Removing the last applicable link returns neutral schema v1 and invalidates the managed validator",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        { mutation: { op: "leave-group", group: "member" } },
      ),
    ],
  },
  {
    id: "GA-07-lock-only",
    title: "A lock-only Client Configuration enrolls empty managed policy and locks the account",
    group: "GA",
    category: "lock-only",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({
      policies: [
        {
          id: "lock-policy",
          kind: "client_configuration",
          document: {},
          linked: "unlinked",
          restrictToOrganization: true,
        },
      ],
    }),
    steps: [
      step("GA-07-step-1", "An unlinked lock draft leaves the member neutral and unlocked", {
        profile: profile([primary(false)]),
        policy: neutral(),
        client: clientNeutral,
      }),
      step(
        "GA-07-step-2",
        "Linking the lock enrolls managed empty policy and locks the organization",
        { profile: profile([primary(true)], "primary"), policy: managed(true, "200"), client: clientManaged(true) },
        { mutation: { op: "attach", id: "lock-policy", target: "default" } },
      ),
      step(
        "GA-07-step-3",
        "Removing the lock returns neutral access and clears the lock",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        { mutation: { op: "detach", id: "lock-policy" } },
      ),
    ],
  },
  {
    id: "GA-08-empty-assignment",
    title: "Empty agent and client configuration assignments still deliver managed schema v2",
    group: "GA",
    category: "empty-assignment",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({
      policies: [
        {
          id: "empty-agent",
          kind: "agent_permissions",
          document: {},
          linked: "unlinked",
        },
        {
          id: "empty-config",
          kind: "client_configuration",
          document: {},
          linked: "unlinked",
        },
      ],
    }),
    steps: [
      step("GA-08-step-1", "Unlinked empty policies keep the member neutral", {
        profile: profile([primary(false)]),
        policy: neutral(),
        client: clientNeutral,
      }),
      step(
        "GA-08-step-2",
        "Linking an empty agent permissions assignment delivers a managed layer",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "attach", id: "empty-agent", target: "default" } },
      ),
      step(
        "GA-08-step-3",
        "Linking an empty client configuration assignment stays managed with no configuration flags",
        { profile: profile([primary(true)]), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "attach", id: "empty-config", target: "default" } },
      ),
    ],
  },
  {
    id: "GA-09-non-enterprise-control",
    title: "Non-Enterprise organizations ignore assignments and locks and return neutral",
    group: "GA",
    category: "non-enterprise-control",
    executionModes: ["fixture", "cloud-api"],
    initial: enrollment({
      plan: "team",
      policies: [
        {
          id: "team-lock",
          kind: "client_configuration",
          document: {},
          linked: "default",
          restrictToOrganization: true,
        },
      ],
      memberGroups: ["member"],
      revision: 1,
    }),
    steps: [
      step("GA-09-step-1", "A linked lock in a non-Enterprise organization stays neutral and unlocked", {
        profile: profile([primary(false)]),
        policy: neutral(),
        client: clientNeutral,
      }),
      step(
        "GA-09-step-2",
        "Switching the organization to Enterprise activates the existing lock assignment",
        { profile: profile([primary(true)], "primary"), policy: managed(true, "200"), client: clientManaged(true) },
        { mutation: { op: "set-plan", plan: "enterprise" } },
      ),
      step(
        "GA-09-step-3",
        "Returning the organization to non-Enterprise is neutral and unlocked again",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        { mutation: { op: "set-plan", plan: "team" } },
      ),
    ],
  },
  {
    id: "GA-10-stale-context",
    title: "Membership loss and organization switches invalidate stale managed context",
    group: "GA",
    category: "stale-context",
    executionModes: ["fixture", "cloud-api"],
    fixture: { multiOrganization: true },
    initial: enrollment({
      policies: [
        {
          id: "group-policy",
          kind: "agent_permissions",
          document: { tools: { read: "deny" } },
          linked: "member-group",
        },
        {
          id: "group-lock",
          kind: "client_configuration",
          document: {},
          linked: "member-group",
          restrictToOrganization: true,
        },
      ],
      memberGroups: ["member"],
    }),
    steps: [
      step("GA-10-step-1", "The group-linked policy enrolls and locks the member", {
        profile: profile([primary(true)], "primary"),
        policy: managed(false),
        client: clientManaged(false),
      }),
      step(
        "GA-10-step-2",
        "Losing the group membership removes the last link and invalidates the managed validator",
        { profile: profile([primary(false)]), policy: neutral("200"), client: clientNeutral },
        { mutation: { op: "leave-group", group: "member" } },
      ),
      step(
        "GA-10-step-3",
        "Rejoining the group restores managed enrollment and the lock",
        { profile: profile([primary(true)], "primary"), policy: managed(false, "200"), client: clientManaged(false) },
        { mutation: { op: "join-group", group: "member" } },
      ),
      step(
        "GA-10-step-4",
        "A token for another organization reports locked_elsewhere and cannot reuse the primary validator",
        {
          profile: profile([{ id: "second", managed: false }], "primary", "locked_elsewhere"),
          policy: neutral("200"),
          client: clientLocked,
        },
        { tokenOrganization: "second" },
      ),
    ],
  },
]

export function gaEnrollmentCatalog(): GaEnrollmentCase[] {
  return GA_ENROLLMENT_CASES.map((entry) => structuredClone(entry))
}

export function gaEnrollmentCategories(cases: readonly GaEnrollmentCase[] = GA_ENROLLMENT_CASES) {
  return [...new Set(cases.map((entry) => entry.category))]
}

export const GA_MULTI_ORG_CASES = GA_ENROLLMENT_CASES.filter((entry) => entry.fixture?.multiOrganization).map(
  (entry) => entry.id,
)

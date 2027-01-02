import { organizationID, secondOrganizationID } from "../fixture/workspace"
import type { GaWireResponseId } from "./types"

export type GaWireResponse = {
  status: number
  body?: Record<string, unknown>
  etag?: string
}

const envelope = {
  organization_id: organizationID,
  max_age_seconds: 300,
}

function managed(
  revision: number,
  policy: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { ...envelope, schema_version: 2, managed: true, revision, policy, ...overrides }
}

const responses: Record<GaWireResponseId, GaWireResponse> = {
  "pre-fix-unassigned-managed-empty": {
    status: 200,
    body: managed(4, {}),
    etag: '"wire-pre-fix-unassigned-managed-empty"',
  },
  "neutral-unassigned-v1": {
    status: 200,
    body: { ...envelope, schema_version: 1, managed: false, revision: 5, policy: {} },
    etag: '"wire-neutral-unassigned-v1"',
  },
  "managed-v2-read-deny": {
    status: 200,
    body: managed(6, {
      agent_permissions: { layers: [{ schema_version: 2, tools: { read: "deny" } }] },
    }),
    etag: '"wire-managed-v2-read-deny"',
  },
  "managed-v2-shell-ask": {
    status: 200,
    body: managed(7, {
      agent_permissions: { layers: [{ schema_version: 2, tools: { bash: "ask" } }] },
    }),
    etag: '"wire-managed-v2-shell-ask"',
  },
  "managed-v2-shell-deny": {
    status: 200,
    body: managed(8, {
      agent_permissions: { layers: [{ schema_version: 2, tools: { bash: "deny" } }] },
    }),
    etag: '"wire-managed-v2-shell-deny"',
  },
  "managed-v1": {
    status: 200,
    body: {
      ...envelope,
      schema_version: 1,
      managed: true,
      revision: 3,
      policy: { agent_permissions: { layers: [{ schema_version: 1, tools: { read: "deny" } }] } },
    },
    etag: '"wire-managed-v1"',
  },
  "future-version": {
    status: 200,
    body: { ...envelope, schema_version: 3, managed: true, revision: 9, policy: {} },
    etag: '"wire-future-version"',
  },
  "future-layer": {
    status: 200,
    body: managed(10, {
      agent_permissions: { layers: [{ schema_version: 3, tools: { read: "deny" } }] },
    }),
    etag: '"wire-future-layer"',
  },
  "mixed-layer-version": {
    status: 200,
    body: managed(11, {
      agent_permissions: { layers: [{ schema_version: 2 }, { schema_version: 1 }] },
    }),
    etag: '"wire-mixed-layer-version"',
  },
  "invalid-envelope": {
    status: 200,
    body: managed(12, {}, { unexpected: true }),
    etag: '"wire-invalid-envelope"',
  },
  "wrong-organization": {
    status: 200,
    body: managed(13, {}, { organization_id: secondOrganizationID }),
    etag: '"wire-wrong-organization"',
  },
  "missing-attachment": {
    status: 500,
    body: { error: "invalid_attachment" },
  },
}

export function wireResponse(id: GaWireResponseId): GaWireResponse {
  return responses[id]
}

export function wireResponseIds(): GaWireResponseId[] {
  return Object.keys(responses) as GaWireResponseId[]
}

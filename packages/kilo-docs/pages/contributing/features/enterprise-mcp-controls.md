---
title: "Enterprise MCP Controls"
description: "Shipped cloud organization MCP guardrails and historical design for organization-managed controls"
---

# Enterprise MCP Controls

{% callout type="info" title="Status" %}
Partial - cloud organization guardrails provide shipped MCP allowlist enforcement. Dashboard-managed member configuration and the tentative encrypted schema below remain historical design and have not shipped.
{% /callout %}

## Overview

Developers can configure MCP (Model Context Protocol) servers, including marketplace servers and custom servers. Enterprise customers may need organization policy for which MCP servers their developers can use.

Cloud organization guardrails now provide an organization-managed allowlist of approved marketplace MCP servers, enforcement modes, audit logging, and policy and connection-reporting APIs. The original proposal for dashboard-managed member configuration remains historical design and is not part of the shipped implementation.

## Current implementation

| Capability | Status | Notes |
|---|---|---|
| Cloud organization guardrails | Current | `organization_guardrails` stores organization MCP allowlist policy |
| Enforcement modes | Current | `off`, `shadow`, and `enforce` control whether guardrails report only or block disallowed MCP servers |
| Admin dashboard allowlist and audit log | Current | Organization administrators manage the MCP allowlist in the admin dashboard, and changes are recorded in the audit log |
| MCP connection events | Current | `organization_mcp_connect_events` records MCP server connection events for organization reporting |
| Member policy API | Current | Member policy `GET` endpoint delivers the organization's effective MCP guardrail policy to clients |
| Connection-report API | Current | Connection-report `POST` endpoint records member MCP connection events |
| Admin tRPC routes | Current | Admin tRPC CRUD/approval routes manage and approve organization guardrails |

The shipped guardrails enforce an organization allowlist of MCP servers. They do not provide dashboard-managed member MCP configuration or replace local MCP configuration files. Enforcement is configured with one of three modes:

| Mode | Behavior |
|---|---|
| `off` | Guardrails do not enforce the MCP allowlist |
| `shadow` | Guardrails evaluate and report MCP activity without blocking it |
| `enforce` | Guardrails block MCP servers outside the organization allowlist |

## Historical design

{% callout type="warning" title="Historical design" %}
The dashboard-managed member configuration, member configuration UI, and encrypted member configuration schema described below are unshipped historical design. Do not treat these surfaces as current APIs or behavior.
{% /callout %}

The original proposal called for replacing local MCP configuration with dashboard-managed member configuration when organization policy was enabled. That member-facing configuration flow has not shipped. The shipped capability is cloud organization guardrails with an administrator-managed allowlist and the policy and reporting APIs described above.

### Historical requirements

- Give organization administrators a dashboard section for MCP policy.
- Show marketplace MCP servers and let administrators select approved entries.
- Default policy to disabled. If policy is enabled, start with marketplace MCP servers selected to avoid unexpected disruption.
- Record allowlist changes in audit logs.
- Let organization members configure approved servers in the dashboard (unshipped historical design).

### Historical system design

{% image src="/docs/img/enterprise-mcp-controls-today.png" alt="Current MCP configuration flow" /%}

{% image src="/docs/img/enterprise-mcp-controls-with-ent-control.png" alt="Historical proposed enterprise MCP controls flow" /%}

The second diagram shows the unshipped design where an organization policy replaces end-user filesystem definitions with dashboard-managed configuration. The shipped guardrails keep local configuration and enforce the organization's MCP server allowlist.

### Tentative schema

{% callout type="warning" title="Historical schema" %}
The following schema has not shipped. Names, storage layout, encryption approach, and API shape are historical design notes and may never match a future implementation.
{% /callout %}

Organization settings could hold allowlist policy:

```ts
const OrganizationSettings_MCPControls = z.object({
  mcp_controls_enabled: z.boolean().optional(),
  mcp_controls_allowed_marketplace_servers: z.string().optional(),
})
```

Dashboard-managed member configuration would require encrypted storage:

```sql
create table if not exists organization_member_mcp_configs (
  id uuid not null default uuid_generate_v4(),
  organization_id uuid not null references organizations(id),
  kilo_user_id text not null references kilocode_users(id),
  config bytea not null,
  created_at timestamptz not null default now()
)
```

Payload shape could start with:

```ts
const OrganizationMemberMCPConfig = z
  .object({ mcp_id: z.string(), parameters: z.record(z.string(), z.string()) })
  .array()
```

### Historical dashboard and API surface

| Surface | Historical behavior |
|---|---|
| `/organizations/:id/mcp-control` | Proposed route for owners to manage the allowlist and members to configure approved MCP servers (unshipped) |
| `GET /api/marketplace/mcps` | Proposed marketplace MCP list for the historical policy UI (unshipped) |
| Organization settings API | Proposed enabled state and allowlist storage (unshipped; current guardrails use `organization_guardrails`) |
| Member MCP config API | Proposed store for encrypted approved MCP configuration (unshipped) |

## Future work

- Organization-provided custom MCP server configurations outside the marketplace
- Dashboard-managed member MCP configuration and encrypted per-member configuration storage
- Project-level MCP configurations
- Tool-call audit reports grouped by user, project, and MCP server

---
title: "Groups"
description: "Organize members into groups and compose policies like model access and managed permissions"
---

# Groups

{% callout type="info" %}
This is an **Enterprise-only** feature. The Groups / Policies page and policy enforcement are available only to organizations on the Enterprise plan.
{% /callout %}

**Groups** let you organize members of your organization and attach **policies** to them, without creating sub-organizations. Groups are flat (no nesting) and a member can belong to any number of groups.

Policies include **model access policies** and **managed permission policies**. Model access policies grant models and providers to group members, layered on top of the organization-wide [Model Access Controls](/docs/collaborate/enterprise/model-access-controls). Managed permission policies control agent permissions and client configuration for members.

## Roles

| Role | What they can do |
|---|---|
| Owner | Create, edit, and delete groups and policies; manage group members; inspect member policies |
| Admin | Create, edit, and delete groups and policies; manage group members; inspect member policies |
| Billing manager | View groups, policies, and policy diagnostics (read-only) |
| Member | See the names of the groups they belong to |

Group and policy management on the web is limited to **Owners** and **Admins**, matching organization management permissions. **Billing managers** have read-only access to groups, policies, and **Inspect member policy** diagnostics. Managing managed permission policies, and modifying groups that have active permission policies attached, requires a browser session; API tokens cannot perform these changes.

## Managing groups

Open **Groups / Policies** in your organization's sidebar on the [Organization dashboard](https://app.kilo.ai). The page has three sections: **Defaults**, **Groups**, and **Policies**.

1. In **Groups**, click **Create group**
2. Give the group a name and optional description
3. Add members
4. Add policies

Deleting a group removes the group, its policy attachments, and its member assignments; reusable named policies remain in the **Policies** section. Members keep whatever access the organization defaults and their remaining groups grant.

Owners and Admins can also list, create, edit members of, and delete groups from the **Groups** row in an organization's hub in the [mobile app](/docs/code-with-ai/platforms/mobile#organization-custom-modes-and-groups). Groups that have active permission policies attached must be modified in a browser session.

## Model access policies

A model access policy has one of four modes:

| Mode | Effect |
|---|---|
| **Use defaults** | Adds no group grant and inherits the member's default access |
| **All organization-approved models** | Grants every model and provider approved by the organization |
| **Specific models and providers** | Grants only the models and providers you select |
| **No model access** | Grants nothing |

Policies compose in layers:

- **Defaults** apply to every direct member before their group policies are combined. Manage them from the **Defaults** section on the Groups / Policies page.
- **Group policies** apply to the group's members. A member in several groups gets the union of those grants.

A member's effective access is the organization ceiling intersected with the default policies plus the union of their group grants:

- Absence of configuration is never a restriction — if no default or group policy applies to a member, their access is unchanged.
- Group grants cannot exceed the organization-wide [Model Access Controls](/docs/collaborate/enterprise/model-access-controls). Models and providers blocked there stay blocked for everyone, and the policy editor marks out-of-ceiling entries as unavailable.
- Only **No model access**, or **Specific models and providers** with nothing selected, results in no access.

Policy changes are enforced everywhere members use models, including the extension, the CLI, and the Slack, Discord, Linear, and GitHub integrations.

## Managed permission policies

{% callout type="info" %}
Managed permission policies are an **Enterprise-only** feature and are available only when your organization has the feature enabled.
{% /callout %}

Managed permission policies let Owners and Admins define reusable named policies in the **Policies** section on the Groups / Policies page. Click **Create policy** to add a policy, then attach it from the **Defaults** section or from the **Groups** section. There are two policy kinds:

- **Agent permissions** — control which capabilities the agent may use.
- **Client configuration** — control client behavior and account settings.

### Agent permissions

A reusable named Agent permission policy controls capabilities across the configuration surface. Policies can set:

| Setting | What it controls |
|---|---|
| `tools` | Tool permissions |
| `shell` | Shell command permissions by shell: `bash`, `powershell`, and `zsh` |
| `mcp_tools` | MCP tool permissions |
| `custom_tools` | Custom tool permissions |
| `unrestricted_mode` | Whether unrestricted mode is available |
| `by_os` | Per-OS permissions composed with the base settings |

Rule actions resolve to **allow**, **ask**, or **deny**; `unrestricted_mode` is **allow** or **deny**. Edit rules in a structured view using the **Built-in & Shell** tab for built-in tools and shell commands, the **MCP & Custom** tab for MCP and custom tools, or the **JSON** tab to edit the same policy as JSON.

MCP tool rules can include an optional URL constraint: an exact HTTP(S) origin with an optional path wildcard. Local MCP tools never satisfy a URL constraint. Custom tool rules can include an optional source constraint for **Plugin** or project tool-file provenance; a rule without a source constraint matches either source.

For the execution OS, both the base settings and the matching `by_os` layer apply, and they compose with the same strictest-wins rule as other layers.

### Client configuration

A Client configuration policy sets the following client behaviors:

- **Disable auto-approve**
- **Disable telemetry**
- **Hide session costs**
- **Disable client BYOK**
- **Block other organizations and personal profiles**

### Composition and enforcement

When several policies apply to a member, they compose in layers across organization defaults, group policies, and matching `by_os` layers. Composition is **strictest wins**: **deny** beats **ask**, and **ask** beats **allow**. The resolved policy is enforced on the client, so members cannot override or loosen organization-managed settings locally.

Enforcement is **fail-closed**: if a client cannot retrieve or evaluate the active policy, it applies the restrictive outcome instead of continuing unrestricted. Changes to managed permission policies take effect for members on their next policy fetch.

### Inspect member policy

Use **Inspect member policy** to see how a member's effective permissions were resolved, including which defaults, groups, and per-OS layers contributed. This diagnostic is available read-only to Owners, Admins, and Billing managers.

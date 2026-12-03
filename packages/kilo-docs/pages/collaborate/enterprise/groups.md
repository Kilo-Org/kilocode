---
title: "Groups"
description: "Organize members into groups and compose policies like model access"
---

# Groups

{% callout type="info" %}
This is an **Enterprise-only** feature. The Groups page and policy enforcement are available only to organizations on the Enterprise plan.
{% /callout %}

**Groups** let you organize members of your organization and attach **policies** to them, without creating sub-organizations. Groups are flat (no nesting) and a member can belong to any number of groups.

**Model access** is the first policy type. It grants models and providers to the members of a group, layered on top of the organization-wide [Model Access Controls](/docs/collaborate/enterprise/model-access-controls). More policy types are planned.

## Roles

| Role | What they can do |
|---|---|
| Owner | Create, edit, and delete groups; manage members and policies |
| Billing manager | View groups and policy settings (read-only) |
| Member | See the names of the groups they belong to |

## Managing groups

Open **Groups** in your organization's sidebar on the [Organization dashboard](https://app.kilo.ai).

1. Click **Create group**
2. Give the group a name and optional description
3. Add members
4. Add policies

Deleting a group removes the group, its policies, and its member assignments. Members keep whatever access the organization defaults and their remaining groups grant.

Owners can also list, create, edit members of, and delete groups from the **Groups** row in an organization's hub in the [mobile app](/docs/code-with-ai/platforms/mobile#organization-custom-modes-and-groups).

## Model access policies

A model access policy has one of three modes:

| Mode | Effect |
|---|---|
| **All** | Grants every model and provider |
| **Selected** | Grants only the models and providers you select |
| **None** | Grants nothing |

Policies compose in layers:

- **Default policies** apply to every direct member before their group policies are combined. Manage them from the **Group policies** card on the Groups page.
- **Group policies** apply to the group's members. A member in several groups gets the union of those grants.

A member's effective access is the organization ceiling intersected with the default policies plus the union of their group grants:

- Absence of configuration is never a restriction — if no default or group policy applies to a member, their access is unchanged.
- Group grants cannot exceed the organization-wide [Model Access Controls](/docs/collaborate/enterprise/model-access-controls). Models and providers blocked there stay blocked for everyone, and the policy editor marks out-of-ceiling entries as unavailable.
- Only an explicit **None** mode, or a **Selected** mode with nothing selected, results in no access.

Policy changes are enforced everywhere members use models, including the extension, the CLI, autocomplete, and the Slack, Discord, Linear, and GitHub integrations.

## Permission policies

A **permission policy** controls which tool calls and shell commands the agent may run. Like model access, it composes in layers: **Default policies** apply to every direct member before their group policies are combined, and **Group policies** apply to the group's members.

A permission policy is a set of rules per tool. Each rule matches a tool or a pattern — a file glob, a URL, or a shell command — and resolves to **allow**, **ask**, or **deny**. Across the layers that apply to a member, the most restrictive matching rule wins: a **deny** anywhere blocks the action, and **ask** requires approval even when a local rule would allow it. Only an explicit **deny** restricts a tool; when no policy applies, the member's access is unchanged.

Build rules with the policy editor on the Groups page:

- The **Rules** editor is the default. Search by tool, pattern, or action; filter by operating system; edit patterns inline and set the operating system each applies to; and reorder rules with a live drag preview.
- Switch to the compact **Tools** table to set one action per tool, or choose **Unrestricted** to grant everything.
- Open the full-height **Raw JSON** editor for direct edits with strict validation.
- **Import** permissions from Kilo JSON or JSONC into the selected scope. Choose **Paste from clipboard** to edit the configuration in a dialog, or **Upload file** to pick a file; both use the same parser, size limit, and destination scope. **Add** keeps existing rules and stops on conflicts, while **Replace** replaces that scope only. Imports and nested **Apply** stay in the draft until you save the policy.

Owners and admins of an allowlisted Enterprise organization can create, edit, delete, and attach named policies. Billing managers have a read-only view, and non-allowlisted organizations cannot author named policies.

### How permission policies are enforced

The policy is enforced everywhere members use Kilo, including the CLI and the VS Code and JetBrains extensions.

- **One-time approvals** — when a policy requires interactive approval, an automatic or saved "always" reply cannot approve the request, and the reason for a refusal is shown. Only an interactive approval proceeds.
- **Auto-approve** — if the policy disables auto-approve, it is turned off for the session.
- **Local credentials** — if the policy disallows locally supplied inference credentials, a request that uses a provider key configured on the member's machine is refused. Organization-managed credentials, saved keys, and routing are unchanged.
- **Session dollars** — if the policy restricts cost visibility, Kilo hides dollar amounts while still showing token counts.
- **Model catalog** — model and provider eligibility is checked against the organization's eligible catalog before submission, and the credentials are checked again before the request is sent.

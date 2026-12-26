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

## When to use Groups vs sub-organizations

Use **Groups** when you want to give different people different model access inside one organization. Members, credits, and usage stay shared across the organization.

Use [sub-organizations](/docs/collaborate/enterprise/sub-organizations) when you need separate budgets, membership, and policy boundaries, such as one per team, business unit, or cost center.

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

For member-facing behavior in VS Code, see [Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions). For local rule syntax and precedence, see [Agent Permissions](/docs/customize/agent-permissions).

### Agent permissions

A reusable named Agent permission policy controls capabilities across the configuration surface. Policies can set:

| Setting | What it controls |
|---|---|
| `tools` | Tool permissions |
| `shell` | Shell command permissions by shell: `bash`, `powershell`, and `zsh` |
| `mcp_tools` | MCP tool permissions |
| `custom_tools` | Custom tool permissions |
| `unrestricted_mode` | Whether unrestricted mode is available |
| `by_os` | Per-OS additions composed with the All OS baseline |

Rule actions resolve to **allow**, **ask**, or **deny**; `unrestricted_mode` is **allow** or **deny**. Edit rules in a structured view using the **Built-in & Shell** tab for built-in tools and shell commands, the **MCP & Custom** tab for MCP and custom tools, or the **JSON** tab to edit the same policy as JSON.

Within a permission block, the last matching rule wins. Tool entries can be a single action or an ordered rule list with an optional fallback; MCP tool and custom tool blocks require an explicit fallback, and each shell block requires an explicit `fallback`, `allowed_shells`, and ordered rule list. When no organization rule or fallback matches an action, the organization policy adds no restriction, so local rules, agent rules, MDM, sandbox, or hard-agent restrictions can still apply.

MCP tool rules can include an optional URL constraint: an exact HTTP(S) origin with an optional path wildcard. Local MCP tools never satisfy a URL constraint. Custom tool rules can include an optional source constraint for **Plugin** or project tool-file provenance; a rule without a source constraint matches either source.

#### Restrict-only allow and strictest-wins composition

Organization policies are **restrict-only ceilings**. An organization **allow** means the organization does not restrict the action. It does **not** force execution or turn on auto-approval: local rules, agent rules, MDM, sandbox restrictions, hard-agent rules, or another managed layer may still ask or deny. Members can tighten access further with local rules, but local settings cannot relax a managed **ask** or **deny**.

All applicable sources compose with **strictest wins**: **deny** beats **ask**, and **ask** beats **allow**. The sources are the organization default policy, every applicable group policy, the matching `by_os` addition, local configuration, and any MDM, sandbox, or hard-agent restriction. Adding another applicable policy can only keep a decision the same or make it stricter: a group policy cannot loosen the organization default, and local rules cannot loosen either one.

#### All OS baseline and OS additions

Every Agent permission policy requires an **All OS** baseline permission set. It can also include optional **Linux**, **macOS**, and/or **Windows** additions under `by_os`. Cloud resolves the applicable policy for a member's execution OS by selecting the All OS baseline plus at most one matching OS addition from each applicable policy source; clients do not choose between OS variants themselves.

OS additions compose with the All OS baseline under the same strictest-wins rule. An OS-specific **allow** cannot weaken an All OS **ask** or **deny**. For example, if All OS sets `tools.edit` to `ask` and the Windows addition sets `tools.edit` to `allow`, the effective decision on Windows is still `ask`. Likewise, if the All OS shell block has an `ask` fallback, adding a Windows rule that allows `Get-Content *` still asks on Windows because the All OS fallback is stricter. An OS addition can tighten a decision: a Windows `deny` or `ask` overrides an All OS `allow`.

#### MCP and custom tool expectations

The `mcp_tools` rules and fallback apply to MCP calls from every entry point: direct MCP tool calls, MCP resource tools, and MCP calls made from code mode. The MCP resource tools are `list_mcp_resources`, `read_mcp_resource`, and `list_mcp_resource_templates`. The same **allow** / **ask** / **deny** ceiling applies at each entry point. An organization **allow** does not bypass stricter local approval or denial: a local **ask** or **deny** still wins.

MCP tool keys use the normalized `{server}_{tool}` name, and MCP resource operations use a server-scoped key. An optional URL constraint matches only a remote server's origin and path; local stdio servers never satisfy a URL constraint. Name or glob matching is not verified server identity, and custom tool `source` distinguishes plugin tools from project tool files without proving which code runs inside the tool.

Managed MCP policy controls tool-call permission only. It does not provide network-egress control, enforce a proxy or firewall, install or remove MCP servers, police registries or marketplaces, manage OAuth or credential configuration, or secure the plugin supply chain. Use separate endpoint, network, server-allowlist, and dependency controls for those layers.

#### Cooperative shell boundary

Shell permissions are evaluated against the submitted command text with the selected shell's parser. For PowerShell, Kilo accounts for built-in alias spellings; when parsing is uncertain or a command cannot be resolved safely, the decision falls back to the stricter result of **ask** or the layer's **deny** fallback and never silently allows. A disabled or unsupported shell is refused with `<shell> is blocked by your organization's policy`, and Kilo does not suggest an alternative shell.

This is a **cooperative** boundary. Kilo does not attest or control shell startup files (such as `~/.bashrc`, `~/.zshrc`, or PowerShell profiles) or member-defined aliases and functions, so a customized shell environment can execute behavior different from the evaluated command text. A member using a policy-unaware or modified client, or another provider, can also bypass client-side policy. Organizations that require stronger assurance should pair managed permission policies with independent endpoint management, MDM, or sandbox controls; this feature does not provide customer-grade shell isolation.

### Client configuration

A Client configuration policy can set the following restrict-only flags:

| Flag | What it controls |
|---|---|
| **Disable auto-approve** | Blocks automatic replies to every required approval in scope. Independently allowed actions still run, and a member's saved auto-approve preference is unchanged. |
| **Disable telemetry** | Stops the client from sending optional usage and diagnostic telemetry. |
| **Hide session costs** | Hides dollar amounts in sessions. This is a presentation control; metering and raw usage data are unchanged. |
| **Disable client BYOK** | Blocks client-local provider credentials (BYOK, custom providers, and custom voice transcription endpoints). Saved credentials are unchanged. |
| **Block other organizations and personal profiles** | Blocks other organizations and personal profiles in Kilo CLI versions that enforce organization locks. This organization lock control is separate from the restrict-only permission flags. |

The permission flags are independent. An enabled flag anywhere in the applicable layers restricts the client; a flag that is false or omitted adds no restriction, and a group policy cannot undo a flag enabled by the organization default.

### Composition and enforcement

Cloud resolves the input policy for the selected member and execution OS: it selects the organization-default and group policies that apply, includes each applicable policy's All OS baseline and matching OS addition as resolved layers, and delivers the resulting anonymous permission layers, effective Client Configuration, revision, and cache lifetime to Core. Cloud does not evaluate commands or tool calls, predict the final runtime decision, or replace Core rule evaluation. Core evaluates rules within each layer and composes the managed layers with local, agent, MDM, sandbox, and hard-agent restrictions using strictest wins.

Enforcement is **fail-closed**. If the client cannot retrieve or validate the active policy, its cached policy expires, it gets an unauthorized or invalid response, or it sees an unsupported policy schema version, new managed operations pause with an organization policy error instead of continuing unrestricted. Restarting the client does not renew an expired cache. Changes to managed permission policies take effect on the member's next policy fetch; pending approvals are rechecked before execution, and a stale approval from an older policy revision is refused so the action must be retried for a new authorization. Commands already started are not terminated.

### Inspect member policy

Use **Inspect member policy** to select a direct member and execution OS and inspect the **Cloud-resolved input to Core**: the applicable organization-default and group policy source names and kinds, the anonymous resolved permission layers, the effective Client Configuration flags, and the policy revision. Diagnostics also shows model access decisions for the current catalog. It is explicitly not a final runtime command decision: local, MDM, sandbox, and hard-agent restrictions are not represented and can still ask or deny.

This diagnostic is available read-only to Owners, Admins, and Billing managers.

### Pilot test matrix

Use this matrix to validate member behavior during the limited pilot. The examples are illustrative, not an organization's real configuration.

| Area | Scenario | Expected decision |
|---|---|---|
| Tool | Organization sets a tool to `ask` | Organization-policy one-time approval prompt; only **Allow once** and **Deny** are offered, and local auto-approve or saved allow rules cannot approve it. |
| Tool | Organization sets a tool to `deny` | Refused immediately by organization policy; a local `allow` cannot override it. |
| Tool | Organization sets a tool to `allow`, local config sets `ask` | Normal local approval prompt; organization `allow` is not forced execution or auto-approval. |
| File | Organization allows `edit`, local or agent rule asks or denies the path | The stricter local or agent decision wins; organization `allow` does not bypass it. |
| File | Organization sets `edit` to `ask` or `deny` | `ask` prompts once through organization policy; `deny` refuses. A local `allow` cannot relax either. |
| Shell | All OS shell rules allow a listed command (for example `git status *`) and the fallback is `ask` | The listed command runs without an organization prompt when no stricter local rule applies; an unlisted command asks under organization policy. |
| Shell | All OS fallback is `ask` and a Windows addition allows `Get-Content *` | On Windows, `Get-Content` still asks once: the All OS `ask` cannot be relaxed by an OS-specific `allow`. |
| Shell | Shell is not in `allowed_shells` or a command matches a `deny` rule | Refused by organization policy (`<shell> is blocked by your organization's policy` for disabled shells); no alternative shell is suggested. |
| MCP | `mcp_tools` allows a tool but local config asks or denies it | Local approval or denial still applies; organization `allow` does not bypass it. |
| MCP | `mcp_tools` denies a tool or sets fallback `deny` | Direct MCP tool calls and code-mode MCP calls are denied; MCP resource tools follow the server-scoped fallback. |
| MCP | `mcp_tools` has a URL-constrained allow rule and the member uses a local stdio server | The URL constraint never matches a local server; the server's tools use name rules and the fallback. |
| Shell startup | Member defines an alias or function in a shell startup profile | Outside the pilot guarantee; evaluated command text may differ from executed behavior. Use endpoint, MDM, or sandbox controls for stronger assurance. |

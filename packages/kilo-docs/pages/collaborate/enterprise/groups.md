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
Organization permission policies are available only to **Enterprise organizations on an allowlist**, and they are **disabled by default**. Supported client minimums: **Kilo Code for VS Code 7.11.3+**, **Kilo CLI/TUI 7.11.3+**, and **Kilo for JetBrains 7.2.1-rc.27+** (bundled Core 7.11.3). **Cloud Agents are not supported yet.**
{% /callout %}

Clients enforce policies client-side. A client that encounters an unsupported policy schema version fails closed and must be updated to a newer version of Kilo before managed operations resume.

1. As an Owner or Admin, open **Groups / Policies** > **Policies** > **Create policy**.
2. Choose **Agent permissions** for tool access or [Client configuration](#client-configuration) for client settings.
3. Name the policy, configure it, and save it.
4. Attach it under **Defaults** for all direct members or **Groups** for specific groups.

{% image src="/docs/img/enterprise/policy-authoring.webp" alt="Create policy drawer for a synthetic example policy showing the Supported clients notice with Kilo Code for VS Code 7.11.3+, Kilo CLI/TUI 7.11.3+, Kilo for JetBrains 7.2.1-rc.27+ bundled Core 7.11.3, and Cloud Agents are not supported yet." width="100%" caption="Create a named policy, then attach it to the defaults or a group. This synthetic example shows the final supported-client notice at the top of the editor." /%}

### Agent permissions

Start with the required **All OS** baseline. Use the editor tabs below or edit the same policy in **JSON**.

| Action | What this policy does |
|---|---|
| **Allow** | Adds no restriction. It does **not** force execution or turn on auto-approval. |
| **Ask** | Requires one-time approval from the member. |
| **Deny** | Blocks the action without prompting. |

- **Rule order:** The last matching rule wins. Put exceptions last.
- **Fallback:** Applies when no rule matches. Without one, the list adds no restriction.
- **Unrestricted mode** (`unrestricted_mode`): Choose **Allow** or **Deny** only.
- **Approval provenance:** clients label organization-policy asks as organization-policy requests, separate from local asks. Local asks under an organization allow keep their normal local wording and choices, while local auto-approve and saved rules cannot answer organization-policy asks.

#### JSON format and built-in tools

In JSON, actions are lowercase strings: `"allow"`, `"ask"`, and `"deny"`. `schema_version` must be `2`, and `unrestricted_mode` accepts only `"allow"` or `"deny"`.

The `tools` map configures built-in tools by name. Each entry is either a shorthand action string or an object with `rules` and an optional `fallback`:

```json
{
  "schema_version": 2,
  "unrestricted_mode": "allow",
  "tools": {
    "edit": { "rules": [{ "pattern": "docs/*", "action": "ask" }], "fallback": "deny" },
    "webfetch": "ask"
  },
  "mcp_tools": {
    "rules": [{ "pattern": "catalog_*", "action": "ask" }],
    "fallback": "deny"
  }
}
```

- **Tool keys:** 1–128 characters using only letters, digits, `_`, `.`, `*`, `:`, and `-`. A maximum of 100 tools is allowed per layer, and the `__proto__` key is rejected.
- **`tools.bash`:** Accepts only a string action. Configure command-level rules under [`shell`](#cooperative-shell-boundary) instead of a rule-list object.
- **`tools.webfetch`:** URL resources have their `http://` or `https://` scheme stripped before pattern matching, so match patterns against `host/path?query` (for example `example.com/docs/*`).
- **Rule lists:** Each rule has `pattern` and `action`. Patterns are 1–512 characters, must contain at least one non-whitespace character, and cannot contain control characters. Up to 100 rules are allowed per rule list.

#### Policy validation limits

- **Layer size:** Up to 32 KiB of JSON per permission layer.
- **Envelope size:** Up to 256 KiB of JSON per delivered policy envelope.
- **Layers:** 1–202 permission layers per policy.
- **Allowed shells:** `allowed_shells` holds up to 16 unique lowercase shell IDs matching `^[a-z][a-z0-9-]{0,31}$`.
- **Cache lifetime:** `max_age_seconds` must be a positive integer up to 300 seconds.

#### File permissions

In **Built-in & Shell**, choose `read` for reads or `edit` for edits, writes, and patches. Set one action for the tool or add rules for paths relative to the worktree root.

**Example:** Ask before changing docs, but block changes to generated docs. Set `tools.edit` in this order:

| Path | Action | Example |
|---|---|---|
| `docs/*` | **Ask** | `docs/guide.md` |
| `docs/generated/*` | **Deny** | `docs/generated/api.md` matches both rules. The second wins. |
| Fallback | **Deny** | `src/main.ts` |

{% image src="/docs/img/enterprise/file-permission-policy.webp" alt="Policy editor showing the docs/* and docs/generated/* path rules, Ask and Deny selected, and a Deny fallback." width="100%" caption="Edit rules for the All OS baseline. The last matching path rule wins." /%}

File rules apply to the selected tool, not to [shell commands](#cooperative-shell-boundary) or MCP calls.

#### MCP and custom tool expectations

In **MCP & Custom**, set a fallback for `mcp_tools`. Match tools by their normalized `{server}_{tool}` name. A name alone doesn't verify server identity.

**Example:** Ask before searching one catalog server. Block all other MCP calls.

| Tool pattern | Server URL | Action |
|---|---|---|
| `catalog_search` | `https://catalog.example.com/mcp` | **Ask** |
| Fallback | Any | **Deny** |

{% image src="/docs/img/enterprise/mcp-permission-policy.webp" alt="Policy editor showing the catalog_search rule with its server URL, Ask selected, and a Deny fallback for other MCP tools." width="100%" caption="Set the MCP tool and its optional URL constraint. Other MCP calls use the Deny fallback." /%}

- **Server URL:** Optional. Use an exact HTTP(S) origin and `*` only in the path. In this example, `catalog_search` on another URL falls back to **Deny**. Even with the same name, local stdio servers never match a URL rule.
- **Coverage:** `mcp_tools` covers direct MCP tool calls, MCP resource tools, and MCP calls made from code mode.
- **Resources:** `list_mcp_resources`, `read_mcp_resource`, and `list_mcp_resource_templates` use a key per server.
- **Limits:** Managed MCP policy controls tool-call permission only. It does not provide network-egress control or manage server installation, credentials, registries, or plugin security.

For `custom_tools`, set a separate fallback. Filter by `source` to match plugin or project tools, or omit it to match both. The source doesn't verify the tool's code.

#### Restrict-only allow and strictest-wins composition

Organization policies are **restrict-only ceilings**. An organization **allow** does not bypass stricter local approval or denial.

Across organization defaults, groups, OS additions, local rules, agent rules, MDM, and sandbox restrictions, **strictest wins**: **deny** beats **ask**, and **ask** beats **allow**.

See [Agent Permissions](/docs/customize/agent-permissions) for local rules and [Organization-managed permissions](/docs/code-with-ai/platforms/vscode#organization-managed-permissions) for VS Code prompts.

#### All OS baseline and OS additions

For each policy, Cloud applies **All OS** plus the matching Linux, macOS, or Windows addition (`by_os`), if present. An OS-specific **allow** cannot weaken an All OS **ask** or **deny**.

| All OS | Windows addition | Result on Windows |
|---|---|---|
| Ask for edits | Allow edits | **Ask** |
| Allow edits | Deny edits | **Deny** |
| Ask for unmatched commands | Allow `Get-Content *` | **Ask** if the All OS fallback applies |

#### Cooperative shell boundary

In **Built-in & Shell**, set `allowed_shells` (`bash`, `powershell`, or `zsh`), ordered rules, and a `fallback` under `shell`.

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

- **Cloud resolution:** Cloud selects the applicable organization-default and group policies, includes each applicable policy's All OS baseline and matching OS addition as resolved layers, and delivers anonymous permission layers, effective Client Configuration, revision, and cache lifetime to Core. Cloud does not evaluate commands or tool calls, predict the final runtime decision, or replace Core rule evaluation.
- **Core evaluation:** Core evaluates rules within each layer and composes the managed layers with local, agent, MDM, sandbox, and hard-agent restrictions using strictest wins.
- **Fail-closed:** If the client cannot retrieve or validate the active policy, its cached policy expires, it gets an unauthorized or invalid response, or it sees an unsupported policy schema version, new managed operations pause with an organization policy error instead of continuing unrestricted. Restarting the client does not renew an expired cache.
- **Changes:** Managed permission policy changes take effect on the member's next policy fetch. Pending approvals are rechecked before execution, and a stale approval from an older policy revision is refused so the action must be retried for a new authorization. Commands already started are not terminated.

### Inspect member policy

Use **Inspect member policy** to select a direct member and execution OS and inspect the **Cloud-resolved input to Core**: the organization-default and group policy source names and kinds, the anonymous resolved permission layers, the effective Client Configuration flags, the policy revision, and model access decisions for the current catalog. It is explicitly not a final runtime command decision: local, MDM, sandbox, and hard-agent restrictions are not represented and can still ask or deny. The diagnostic is available read-only to Owners, Admins, and Billing managers.

{% image src="/docs/img/enterprise/member-policy-diagnostics.webp" alt="Effective member policy drawer for synthetic example data showing the Supported clients notice, the selected Example member placeholder (member@example.com) with Windows execution OS, Example model access, group policy sources, and agent permission layers with a revision." width="100%" caption="Inspect member policy shows the Cloud-resolved input to Core for a selected placeholder synthetic member and execution OS." /%}

### Behavior matrix

Use this matrix to understand member behavior in supported clients. The examples are illustrative, not an organization's real configuration.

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
| Shell startup | Member defines an alias or function in a shell startup profile | Outside the cooperative boundary; evaluated command text may differ from executed behavior. Use endpoint, MDM, or sandbox controls for stronger assurance. |

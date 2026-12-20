---
title: "Kilo v2 for Enterprise"
description: "One-page enterprise deployment guide for Kilo v2: managed policies, MDM, provider, MCP, and tool restrictions, OS sandboxing, and Kilo Cloud governance."
noindex: true
---

# Enterprise

Kilo v2 gives security and platform teams two complementary control planes:

1. **Machine-level managed configuration and policies:** Deploy settings and policy rules via OS system paths or MDM. Managed settings take precedence over user and repository settings; a matching managed policy decides whether an action is allowed.
2. **Kilo Cloud Enterprise governance:** Centralized [SSO](/docs/collaborate/enterprise/sso), [Sub-organizations](/docs/collaborate/enterprise/sub-organizations), [Groups](/docs/collaborate/enterprise/groups), [Model Access Controls](/docs/collaborate/enterprise/model-access-controls), and [Audit Logs](/docs/collaborate/enterprise/audit-logs).

## Managed configuration locations

Place managed `kilo.json` (or `kilo.jsonc`) in the system directory for each platform:

| Platform | System configuration file |
|---|---|
| macOS | `/Library/Application Support/kilo/kilo.json` |
| Linux | `/etc/kilo/kilo.json` |
| Windows | `C:\ProgramData\kilo\kilo.json` |

On macOS, Kilo v2 also reads MDM managed preferences from `/Library/Managed Preferences/[<user>/]ai.opencode.managed.plist`.

{% callout type="warning" title="Lock down C:\\ProgramData\\kilo on Windows" %}
v1 and v2 read the same managed config directory. Preserve any policy already deployed there. Before deploying changes, verify that `Administrators` or `SYSTEM` owns the directory and its files, only those principals can write to them, and standard users have read and execute access.
{% /callout %}

Do not use `{env:...}` or `{file:~/...}` substitutions in managed config files, because users control their own environment and home directory.

## Policies vs. permissions

In Kilo v2, **`policies`** and **`permissions`** serve different roles:

- **`permissions`** control per-agent tool use (`allow`, `ask`, `deny`). The last matching permission rule wins, subject to the agent's built-in limits and any policy denials.
- **`policies`** allow or deny an action without prompting. A user or repository rule cannot override a matching managed policy.

`policies` replaces v1's `enabled_providers` and `disabled_providers` lists (v1 files still load and normalize automatically).

### Policy evaluation order

Within one file, the **last matching statement wins** (put broad `deny` rules first, then specific `allow` exceptions). Across sources, higher authority always overrides lower authority:

1. macOS MDM managed preferences (highest)
2. System `kilo.json(c)` (`/Library/Application Support/kilo`, `/etc/kilo`, `%ProgramData%\kilo`)
3. Connected integration or well-known remote policies
4. Global `~/.config/kilo/kilo.json(c)`
5. Explicit file (`KILO_CONFIG`), then project `kilo.json(c)` and `.kilo/kilo.json(c)`
6. Additional directory (`KILO_CONFIG_DIR`), then inline JSON (`KILO_CONFIG_CONTENT`, lowest)

Separately, signed-in Kilo Cloud organization policies are enforced directly at the permission and provider boundary (failing closed when unverifiable) and cannot be relaxed by user or project configuration.

### Policy actions

| Action | Resource format | Controls |
|---|---|---|
| `provider.use` | Provider ID (for example `kilo`, `anthropic`, `openai`, custom ID) | Which model providers appear in the catalog and can be used. |
| `tool.use` | Permission action and pattern as `action:pattern` (for example `shell:git push *`, `read:*/.ssh/*`) | Hard-denies tool calls, overriding agent rules and saved approvals. |
| `mcp.use` | Configured MCP server name | Which MCP servers can load. |
| `skill.use` | Skill ID | Which skills can load. |
| `plugin.use` | Unversioned npm package name, git URL, or absolute path | Which plugins can load. |
| `integration.connect` | Integration ID | Which integrations `/connect` lists and allows connecting. |
| `integration.use` | Integration ID, or integration ID and account separated by `#` (for example `github`, `github#work`) | What a connected integration can supply (providers, models, web search, MCP servers). |
| `websearch.use` | Web search provider ID | Which web search backends the `websearch` tool can use. |

## Ready-to-deploy policy templates

### 1. Allow only an approved internal gateway

Deny all providers, then allow only your approved provider. Replace the URL and `company-chat` with your gateway endpoint and a model ID it serves:

```jsonc
{
  "providers": {
    "company-ai": {
      "package": "aisdk:@ai-sdk/openai-compatible",
      "settings": {
        "baseURL": "https://ai.company.example/v1"
      },
      "models": { "company-chat": {} }
    }
  },
  "policies": [
    { "action": "provider.use", "resource": "*", "effect": "deny" },
    { "action": "provider.use", "resource": "company-ai", "effect": "allow" }
  ]
}
```

### 2. Restrict MCP servers, dangerous tools, and plugins

```jsonc
{
  "policies": [
    { "action": "mcp.use", "resource": "*", "effect": "deny" },
    { "action": "mcp.use", "resource": "github", "effect": "allow" },
    { "action": "plugin.use", "resource": "*", "effect": "deny" },
    { "action": "tool.use", "resource": "shell:git push *", "effect": "deny" },
    { "action": "tool.use", "resource": "read:*/.ssh/*", "effect": "deny" },
    { "action": "tool.use", "resource": "edit:*.env", "effect": "deny" }
  ]
}
```

## Additional Kilo security and privacy controls

Combine `policies` with Kilo's built-in workstation and cloud guardrails:

- **OS sandboxing (`sandbox`):** Off by default on macOS and Linux. Setting `sandbox: { enabled: true, network: "deny" }` in managed config enables write and network restrictions for new sessions without a saved preference. Users can still turn the sandbox off for a session, and Kilo remembers that choice for the project. Use managed `policies` for tool denials that must apply regardless of the sandbox setting. See [Sandboxing](/docs/getting-started/settings/sandboxing).
- **Zero-training model filter (`hide_prompt_training_models: true`):** Hides Kilo Gateway models that may train on prompts and denies provider data collection.
- **Auto-approve guardrail (`auto_approve: true`):** Saved auto-approve is the global `auto_approve` config key rather than a permission rule. Project rules can narrow it, managed policies can prevent enabling it, and explicit policy denies always take precedence.
- **Privacy mode (`privacy_mode: true`):** Blurs account email, balance, and team name in the TUI.
- **Kilo Cloud Enterprise controls:** Manage organization-wide [SSO](/docs/collaborate/enterprise/sso), [Sub-organizations](/docs/collaborate/enterprise/sub-organizations), [Groups](/docs/collaborate/enterprise/groups), [Model Access Controls](/docs/collaborate/enterprise/model-access-controls), and [Audit Logs](/docs/collaborate/enterprise/audit-logs).

## Verify your deployment

1. Run `kilo debug config` as a standard user and verify the managed `policies` appear in the resolved configuration JSON.
2. Open `/models` and confirm that only models from approved providers appear. If you also restrict `integration.connect`, check the available sign-in options in `/connect`.
3. Trigger a denied tool call and verify it fails with `Blocked by configuration policy` without prompting.
4. Check the server log for policy validation warnings (invalid statements are dropped with a warning while remaining statements continue to apply).

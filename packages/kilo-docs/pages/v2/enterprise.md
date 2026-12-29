---
title: "Kilo v2 for Enterprise"
description: "One-page enterprise deployment guide for Kilo v2: managed policies, MDM, provider controls, OS sandboxing, and Kilo Cloud governance."
noindex: true
---

# Enterprise

Kilo v2 gives security and platform teams two complementary control planes:

1. **Machine-level managed configuration:** Deploy settings via OS system paths or MDM. Managed settings take precedence over user and repository settings for ordinary configuration. Policy rules (`experimental.policies`) currently load only from global and project v2 config sources, not from managed system config, MDM preferences, environment config outside the global directory (`KILO_CONFIG`, `KILO_CONFIG_CONTENT`), or remote config; a higher-authority global policy wins over project policy.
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

- **`permissions`** control per-agent tool use (`allow`, `ask`, `deny`). The last matching permission rule wins, subject to the agent's built-in limits.
- **`policies`** allow or deny provider use without prompting. Global policy takes precedence over project policy, so a project rule cannot override a matching global policy.

`policies` replaces v1's `enabled_providers` and `disabled_providers` lists (v1 files still load and normalize automatically).

### Policy evaluation order

Within one file, the **last matching statement wins** (put broad `deny` rules first, then specific `allow` exceptions). Currently, Kilo loads `experimental.policies` from only two config sources, with higher authority overriding lower authority:

1. Global config `~/.config/kilo/kilo.json(c)`, or the directory set in `KILO_CONFIG_DIR` when that variable is set (highest)
2. Project `kilo.json(c)` and `.kilo/kilo.json(c)` (lowest)

Managed system config, macOS MDM preferences, environment-based config (`KILO_CONFIG`, `KILO_CONFIG_CONTENT`), and connected integration or well-known remote config are not currently evaluated as policy sources. `KILO_CONFIG_DIR` replaces the global config directory for all configuration sources, including `experimental.policies` and file-based definitions, so policies in `$KILO_CONFIG_DIR/kilo.json(c)` are evaluated as the global (highest-authority) policy source while `~/.config/kilo/kilo.json(c)` is not read. Other settings from these sources still follow the configuration precedence in [Configuration](/docs/v2/config#file-locations-and-precedence).

Separately, signed-in Kilo Cloud organization policies are enforced directly at the permission and provider boundary (failing closed when unverifiable) and cannot be relaxed by user or project configuration.

### Policy actions

| Action | Resource format | Controls |
|---|---|---|
| `provider.use` | Provider ID (for example `kilo`, `anthropic`, `openai`, custom ID) | Which model providers appear in the catalog and can be used. |

## Ready-to-deploy policy template

### Allow only an approved internal gateway

Configure your gateway provider, then deny all providers and allow only that provider. Replace the URL and `company-chat` with your gateway endpoint and a model ID it serves:

```jsonc
{
  "providers": {
    "company-ai": {
      "api": {
        "type": "aisdk",
        "package": "@ai-sdk/openai-compatible",
        "url": "https://ai.company.example/v1"
      },
      "models": { "company-chat": {} }
    }
  },
  "experimental": {
    "policies": [
      { "action": "provider.use", "resource": "*", "effect": "deny" },
      { "action": "provider.use", "resource": "company-ai", "effect": "allow" }
    ]
  }
}
```

## Additional Kilo security and privacy controls

Combine `policies` with Kilo's built-in workstation and cloud guardrails:

- **OS sandboxing (`sandbox`):** Off by default on macOS and Linux. Setting `sandbox: { enabled: true, network: "deny" }` in managed config enables write and network restrictions for new sessions without a saved preference. Users can still turn the sandbox off for a session, and Kilo remembers that choice for the project. Use managed configuration with `permissions` for tool restrictions that must apply regardless of the sandbox setting. See [Sandboxing](/docs/getting-started/settings/sandboxing).
- **Zero-training model filter (`hide_prompt_training_models: true`):** Hides Kilo Gateway models that may train on prompts and denies provider data collection.
- **Auto-approve guardrail (`permission` rule):** Saved auto-approve (`/auto-approve`) is not a config key. Toggling it persists a global allow-all permission rule (`permission` `"*"` -> `"*"` -> `allow`) shared across clients. Project rules can narrow that rule, and explicit `deny` rules and interactive prompts still apply. A managed organization policy can prevent enabling saved auto-approve. In the VS Code extension, the separate `Ctrl+Alt+A` (`Cmd+Alt+A` on macOS) shortcut toggles the VS Code-only setting `kilo-code.new.autoApprove.enabled`; while enabled, VS Code automatically replies `"once"` to eligible permission requests at runtime without modifying the shared global CLI config. A managed organization policy that disables auto-approve also blocks this VS Code toggle and rejects automatic replies.
- **Privacy mode (`privacy_mode: true`):** Blurs account email, balance, and team name in the TUI.
- **Kilo Cloud Enterprise controls:** Manage organization-wide [SSO](/docs/collaborate/enterprise/sso), [Sub-organizations](/docs/collaborate/enterprise/sub-organizations), [Groups](/docs/collaborate/enterprise/groups), [Model Access Controls](/docs/collaborate/enterprise/model-access-controls), and [Audit Logs](/docs/collaborate/enterprise/audit-logs).

## Verify your deployment

1. Run `kilo debug config` as a standard user and verify that the expected global and project policy statements appear in the resolved configuration JSON.
2. Open `/models` and confirm that only models from approved providers appear.
3. Check the server log for policy validation warnings (invalid statements are dropped with a warning while remaining statements continue to apply).

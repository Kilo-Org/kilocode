---
title: "Authentication"
description: "Configure Kilo Code and connect to your AI providers"
---

# Authentication

When you install Kilo Code, you'll be prompted to sign in or create a free account. This automatically configures everything you need to get started. You can sign in with your email address, ChatGPT, Claude, Google, Apple, GitHub, GitLab, Discord, LinkedIn, or Anaconda, or through your organization's single sign-on.

## Quick Start with Kilo Account

{% tabs %}
{% tab label="VS Code" %}

The extension prompts you to sign in when you first open Kilo Code in VS Code. Click **Sign In** and complete the browser-based flow. Sign-in applies across extension surfaces, including the sidebar and Agent Manager.

{% /tab %}
{% tab label="JetBrains" %}

1. Open **Settings → Tools → Kilo Code**
2. Open **User Profile**
3. Click **Login with Kilo Code** and complete the browser-based sign-in flow

The **User Profile** view also shows a sign-in URL and code that you can open in a browser on another device.

{% /tab %}
{% tab label="CLI" %}

Run the account login command and follow the browser-based sign-in flow:

```bash
kilo account login
```

This may open your browser to complete authentication. Once signed in, your credentials are stored locally and used for all future sessions.

To verify your account status:

```bash
kilo account status
```

{% /tab %}
{% /tabs %}

### Sign in with ChatGPT

You can use ChatGPT to sign in to Kilo, connect your subscription for model requests, or both. These are separate options and neither requires an OpenAI API key. See [using ChatGPT with Kilo](/docs/ai-providers/openai-chatgpt-plus-pro) for setup and billing details.

### Sign in with Claude

You can use your Claude account to sign in to Kilo. Signing in does not change who pays for model requests. To have Anthropic bill your Claude usage directly, see [Claude linked billing](/docs/ai-providers/claude-linked-billing).

{% callout type="tip" title="Add Credits" %}
[Add credits to your account](https://app.kilo.ai/profile), or sign up for [Kilo Pass](https://kilo.ai/pricing/kilo-pass).
{% /callout %}

## Sign in from a remote or headless machine

The CLI opens your browser by default. It automatically uses a device code instead when it cannot show a browser:

- Standard input or output is not a TTY, such as in a script or CI job.
- The session runs over SSH (`SSH_CONNECTION` or `SSH_TTY` is set).
- Kilo runs on Linux without `DISPLAY` or `WAYLAND_DISPLAY`.
- Launching the browser fails.

To force the device-code flow even when a browser is available, pass `--device`:

```bash
kilo account login --device
```

Kilo prints a verification URL and a code. Open the URL in a browser on any device, sign in with the same Kilo account, and enter the code.

In VS Code, the sign-in card shows a code and verification URL that you approve in your browser. Remote VS Code windows (SSH, containers, Codespaces) use device-code authorization and forward approval links to your local browser.

If your account belongs to an organization that requires authorization or single sign-on (SSO), Kilo may prompt you to complete your organization's SSO during or right after sign-in. See [SSO](/docs/collaborate/enterprise/sso) for organization setup.

- When you run `kilo account login`, you must authorize a required organization to finish signing in.
- In VS Code and the TUI, sign-in completes in a fail-closed organization-required state until you select and authorize the organization in the VS Code **Profile** selector, the TUI sign-in prompt, or `/teams`.
- In JetBrains, organization-scoped features stay blocked until you select and authorize the organization in **User Profile**.
- If authorization of an optional default organization is not completed, the CLI remains signed in to your personal account and prints the command to authorize the organization later.

## Switch organizations

If you belong to one or more Kilo organizations, you can choose which organization Kilo Gateway uses for requests, billing, and organization policy. Your selection also determines local organization policy and which models are available. Your account's rules always apply over a selection: a required organization cannot be left, and a disabled personal account cannot be selected.

### VS Code

1. Open your Kilo account **Profile** view.
2. Use the organization selector. When organization policy applies to your account, the selector is labeled **Organization policy**; otherwise it is labeled **Account**. The current value shows the organization name or **Personal Account**. If a required selection is still missing, the selector shows **Select an organization**; if a saved selection is no longer listed, it shows **Unavailable account**.
3. Select an organization or **Personal Account** when your account allows it. Selecting **Personal Account**, or switching to an organization whose policy grant is cached (or can be minted silently), completes without opening your browser. Only organizations that need fresh authorization require approval in the browser.

When approval is required, an inline challenge card shows the status and provides **Open Browser** and **Cancel**. For a device-code challenge, the card also shows a copyable code and a countdown. Remote VS Code windows use device-code authorization and forward approval links to your local browser.

The selector remembers the organization for the current workspace so that workspace's CLI restores it the next time it starts. Signing out clears the workspace choice. A new window or workspace without a saved choice starts from the account's last selected window organization. Organizations you switch away from are cached locally, so returning to an organization you already authorized does not open the browser again.

### JetBrains

1. Open **Settings → Tools → Kilo Code** and open **User Profile**.
2. Use the organization selector to choose an organization or **Personal Account**. The **User Profile** view shows **Select an organization** when a required selection is still missing. If your account is restricted to an organization, organization policy applies to the account and **Personal Account** is unavailable.
3. Approve the organization change in your browser when prompted, or use the device code shown in the plugin when Kilo cannot open a browser.

Organization policy controls what the plugin allows locally, including permissions, unrestricted mode, telemetry, and local inference credentials. See [Organization-managed policies](/docs/code-with-ai/platforms/jetbrains#organization-managed-policies) for the JetBrains behavior.

### CLI

Use `kilo account` to check your account and switch organizations:

| Command | Purpose |
|---|---|
| `kilo account status` | Show the signed-in account and selected organization |
| `kilo account select-organization <id>` | Select an organization by its UUID |
| `kilo account select-organization <id> --device` | Select an organization using a device code |
| `kilo account personal` | Switch to your personal account |
| `kilo account profile` | Print your account profile as JSON |
| `kilo account logout` | Sign out and revoke your Kilo account credentials |

After sign-in, the CLI lists available organizations and prints the command to select one. `kilo account select-organization <id>` opens your browser to approve the organization, or falls back to a device code under the same conditions as sign-in. `kilo account select-organization personal` is equivalent to `kilo account personal`. If your account is restricted to a required organization, `kilo account status` reports it and shows the command to select it.

### TUI

In an interactive CLI session, run `/teams` to choose an organization or your personal account from your membership list. Your choice is saved for future sessions. See [Using the CLI in an Organization](/docs/code-with-ai/platforms/cli#using-the-cli-in-an-organization) for how non-interactive runs resolve the organization.

## Credential storage

Kilo stores account metadata and credentials under a per-platform account directory:

| Platform | Directory |
|---|---|
| Linux | `$XDG_DATA_HOME/kilo-uts` (or `~/.local/share/kilo-uts`) |
| macOS | `~/Library/Application Support/kilo-uts` |
| Windows | `$XDG_DATA_HOME/kilo-uts` when `XDG_DATA_HOME` is an absolute local-drive path, otherwise `%LOCALAPPDATA%\kilo-uts` |

On Windows, an absolute local-drive `XDG_DATA_HOME` (for example `C:\Users\you\AppData\Local\Kilo`) stores account data under `$XDG_DATA_HOME/kilo-uts`; relative, UNC, extended, root-relative, and MSYS paths fall back to `%LOCALAPPDATA%\kilo-uts`. An existing account directory in `%LOCALAPPDATA%\kilo-uts` is not moved automatically when `XDG_DATA_HOME` is set. Unset `XDG_DATA_HOME` to keep using the existing directory, or sign in again to create credentials under the XDG location.

By default, Kilo keeps a vault key in the operating system's credential store—macOS Keychain, Windows Credential Manager, or Linux Secret Service through `gdbus` and `secret-tool`—and stores account credentials encrypted in an owner-only vault in the account directory.

When Kilo cannot use a native credential store during a new sign-in, for example on a Linux system without a Secret Service or in a container or SSH session without a usable keyring, it automatically falls back to owner-only credential files in the account directory. Kilo pins the storage backend to the account when the first sign-in is saved, so later sessions resolve the same backend even if a keyring is temporarily unavailable.

On Linux, you can choose file custody for a new sign-in even when a keyring is available by setting `KILO_ACCOUNT_BACKEND=file`:

```bash
KILO_ACCOUNT_BACKEND=file kilo account login --device
```

`KILO_ACCOUNT_BACKEND=file` applies only on Linux and only when no storage backend has been saved yet. To move an existing Linux sign-in from keyring custody to file custody for SSH or headless use, sign out in a session where the keyring is available, then sign in with `KILO_ACCOUNT_BACKEND=file`:

```bash
kilo account logout
KILO_ACCOUNT_BACKEND=file kilo account login --device
```

## Kilo Gateway API Key

If you're using the [Kilo AI Gateway](/docs/gateway/) outside of the Kilo Code extension (for example, with the Vercel AI SDK or OpenAI SDK), you'll need an API key. Kilo supports two current key types, personal access tokens and organization bot keys, plus a legacy compatibility key.

### Personal access tokens

Personal access tokens (`kilo_pat_...`) are the recommended credential for personal and organization-scoped access. To create one:

1. Go to [app.kilo.ai/profile](https://app.kilo.ai/profile) and open **Personal access tokens**.
2. Click **New token**.
3. Enter a name (1–100 characters) and choose an expiration from 1 to 365 days. The default is 90 days, with 30d, 90d, 180d, and 1y presets.
4. Select a context: **Personal account** or an organization you belong to. Personal-context tokens reject the `X-KiloCode-OrganizationId` header. Organization-context tokens bill only that organization.
5. Select scopes. `kilo-gateway:inference` is selected by default. When sandbox access is enabled for the selected context, you can also grant `cloud-agent-next:sandboxes.v1.read`, `cloud-agent-next:sandboxes.v1.use`, and `cloud-agent-next:sandboxes.v1.config`. You cannot edit scopes after creation.
6. Create the token and copy it. It is shown only once.

You can revoke a token individually from **Personal access tokens** without signing out. Each account can have up to 100 active personal access tokens.

### Organization bot keys

Organization bot keys (`kilo_bot_...`) are inference-only keys for shared organization workloads. Organization owners and admins can mint them:

1. Go to `https://app.kilo.ai/organizations/<org-id>/service-accounts` (replace `<org-id>` with your organization ID), or open your organization in [app.kilo.ai](https://app.kilo.ai) and select **Service Accounts**.
2. Open the Service Account card and find **API Keys (`kilo_bot_`)**.
3. Enter a required **Key Name** for the key.
4. Choose an expiration from 1 to 365 days. The default is 90 days.
5. Click **Mint Bot Key**.
6. Copy the key. It is shown only once.

Bot keys are scoped to `kilo-gateway:inference` and can be revoked individually. An organization can have up to 100 active bot keys. Keys bill to the organization under the Service Account's daily and monthly spend limits, which block further paid inference requests when exceeded without suspending the Service Account. If the creator of a bot key leaves the organization, the key is flagged and stops after a 7-day grace window unless an organization Owner or Admin keeps it. See [Organization Service Accounts](/docs/gateway/oauth#organization-service-accounts).

### Use a Kilo API key with the CLI

Set `KILO_API_KEY` to run the Kilo CLI without `kilo account login`, for example in scripts, tools, and behind a credential proxy:

```bash
KILO_API_KEY=kilo_pat_... kilo run -m kilo/kilo-auto/free "say hello"
```

- Use a personal access token for your own scripts and tools.
- Use an organization bot key for automation the organization owns.
- In CI, prefer [workload OIDC token exchange](/docs/collaborate/teams/service-accounts#workload-oidc-token-exchange) with a Service Account. You can pass the exchanged access token in `KILO_API_KEY`. Use a long-lived key only if you must.

When `KILO_API_KEY` is set, it is the only credential the CLI uses for Kilo Gateway requests, even if you are also signed in: the model catalog, chat, image generation, audio transcription, and codebase indexing embeddings. If the key is rejected, the run fails with the reason; it does not fall back to your signed-in account. Unset `KILO_API_KEY` to use your account again.

A key run applies no organization policy and never adds sessions to your signed-in account's session history. Some features accept only a signed-in session, never a key:

- Custom auto routers and Kilo web search are refused while `KILO_API_KEY` is set. Unset it and sign in to use them. To search through MCP instead, set `KILO_WEBSEARCH_PROVIDER=exa`.
- Cloud Agents always run as your signed-in account, even when `KILO_API_KEY` is set, and are unavailable without one.

On Kilo's own hosts the CLI accepts only personal access tokens (`kilo_pat_...`), bot keys (`kilo_bot_...`), and workload access tokens from the OIDC exchange, and refuses a legacy API key before sending any request. When `KILO_AI_GATEWAY_URL` or `KILO_API_URL` points to another host, such as a credential proxy, the CLI does not check the value of `KILO_API_KEY`; it sends it as the bearer token and the proxy decides whether to accept it. The URL must use `https`, except for a proxy on localhost, and must not contain a username or password.

Run `kilo account status` to see which credential is active. The key is always shown masked:

```
Using: Kilo API key from KILO_API_KEY (kilo_pat_…KW4w, personal access token)
Not in use: signed-in account you@example.com (KILO_API_KEY takes precedence)
```

### Legacy API key

{% callout type="warning" title="Legacy API key" %}
The **Legacy API key** in the **Support** card on [app.kilo.ai/profile](https://app.kilo.ai/profile) is a 30-day compatibility JWT retained for older Kilo clients. Prefer a personal access token for new integrations.

**Reset API Token** revokes all personal access tokens, all unexpired legacy API keys, and signs out every session. It does not rotate a single key.
{% /callout %}

## Using Another API Provider

If you prefer to use your own API key or existing subscription, Kilo Code supports **over 30 providers**. Here are some popular options to get started:

| Provider | Best For | API Key Required |
|---|---|---|
| [ChatGPT Go/Plus/Pro](/docs/ai-providers/openai-chatgpt-plus-pro) | Use your existing subscription | No |
| [OpenRouter](/docs/ai-providers/openrouter) | Access multiple models with one key | Yes |
| [Anthropic](/docs/ai-providers/anthropic) | Direct access to Claude models | Yes |
| [OpenAI](/docs/ai-providers/openai) | Access to GPT models | Yes |

{% callout type="info" title="Many More Providers Available" %}
These are just a few examples! Kilo Code supports many more providers including Google Gemini, DeepSeek, Mistral, Ollama (for local models), AWS Bedrock, Google Vertex, and more. See the complete list at [AI Providers](/docs/ai-providers/).
{% /callout %}

### OpenRouter

1. Go to [openrouter.ai](https://openrouter.ai/) and sign in
2. Navigate to [API keys](https://openrouter.ai/keys) and create a new key
3. Copy your API key

{% image src="/docs/img/connecting-api-provider/connecting-api-provider-4.png" alt="OpenRouter API keys page" width="600px" caption="Create and copy your OpenRouter API key" /%}

### Anthropic

1. Go to [console.anthropic.com](https://console.anthropic.com/) and sign in
2. Navigate to [API keys](https://console.anthropic.com/settings/keys) and create a new key
3. Copy your API key immediately—it won't be shown again

{% image src="/docs/img/connecting-api-provider/connecting-api-provider-5.png" alt="Anthropic console API Keys section" width="600px" caption="Copy your Anthropic API key immediately after creation" /%}

### OpenAI

1. Go to [platform.openai.com](https://platform.openai.com/) and sign in
2. Navigate to [API keys](https://platform.openai.com/api-keys) and create a new key
3. Copy your API key immediately—it won't be shown again

{% image src="/docs/img/connecting-api-provider/connecting-api-provider-6.png" alt="OpenAI API keys page" width="600px" caption="Copy your OpenAI API key immediately after creation" /%}

### Configuring Your Provider

{% tabs %}
{% tab label="VS Code" %}

1. Open Kilo Code in VS Code
2. Click the gear icon ({% codicon name="gear" /%}) in the extension UI to open **Settings**
3. Go to the **Providers** tab
4. Select your provider and enter your API key
5. Choose your model

These settings apply across the extension, including the sidebar and Agent Manager. Agent Manager does not need separate provider or Kilo CLI authentication setup.

{% /tab %}
{% tab label="JetBrains" %}

1. Open **Settings → Tools → Kilo Code**
2. Go to the **Providers** tab
3. Select your provider and enter your API key
4. Choose your model in **Models**

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable:

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
```

Or use `kilo auth login` for providers that support OAuth, such as GitHub Copilot or ChatGPT Go, Plus, or Pro.

To set a default model:

```jsonc
{
  "model": "anthropic/claude-sonnet-4-20250514",
}
```

{% /tab %}
{% /tabs %}

{% callout type="info" title="Need Help?" %}
Reach out to our [support team](mailto:hi@kilo.ai) or join our [Discord community](https://kilo.ai/discord).
{% /callout %}

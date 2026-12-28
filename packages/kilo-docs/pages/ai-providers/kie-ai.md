---
title: "Using Kie AI with Kilo Code"
description: "Configure Kie AI in Kilo Code using native OpenAI Responses and Anthropic Messages custom provider endpoints."
sidebar_label: Kie AI
---

# Using Kie AI With Kilo Code

[Kie AI](https://kie.ai/) is a unified AI API gateway that serves frontier coding and reasoning models over their native vendor wire protocols rather than translating every model through a single chat completions adapter. You can connect Kie AI in Kilo Code as a custom provider using Kilo Code's built-in **OpenAI Responses** (`@ai-sdk/openai`) and **Anthropic Messages** (`@ai-sdk/anthropic`) transports.

**Website:** [https://kie.ai/](https://kie.ai/)

## Before you begin

1. Create an account at [kie.ai](https://kie.ai/).
2. Generate an API key at [kie.ai/api-key](https://kie.ai/api-key) and store it in `KIE_API_KEY`.
3. Query the live `/models` endpoint for the protocol surface you plan to use so you configure an exact model slug enabled for your account.

## Protocol endpoints

Kie AI exposes separate base URLs per native wire protocol. Kilo Code appends `/responses` or `/messages` automatically, so configure only the base URL shown below:

| Model family | Kilo Code Provider API | CLI `npm` package | Base URL | Models listing endpoint |
|---|---|---|---|---|
| OpenAI (`gpt-*`) | **OpenAI Responses** | `@ai-sdk/openai` | `https://api.kie.ai/openai/v1` | `GET https://api.kie.ai/openai/v1/models` |
| Anthropic (`claude-*`) | **Anthropic Messages** | `@ai-sdk/anthropic` | `https://api.kie.ai/anthropic/v1` | `GET https://api.kie.ai/anthropic/v1/models` |
| xAI (`grok-*`) | **OpenAI Responses** | `@ai-sdk/openai` | `https://api.kie.ai/xai/v1` | `GET https://api.kie.ai/xai/v1/models` |

{% callout type="note" %}
Kie AI authenticates every endpoint with `Authorization: Bearer <KIE_API_KEY>`. When configuring an **Anthropic Messages** custom provider, pass the key via `options.authToken` in global `kilo.json` (or add a custom `Authorization` header set to `Bearer <your-kie-api-key>` under **Headers** in VS Code with **API key** left empty), because `@ai-sdk/anthropic` sends `options.apiKey` via `x-api-key`, which returns HTTP `401`.
{% /callout %}

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) in Kilo Code and go to the **Providers** tab.
2. Scroll to the bottom of the provider list and click **Custom provider**.
3. Configure an OpenAI Responses or Anthropic Messages endpoint:
   - **For OpenAI or xAI models:**
     - **Provider ID:** `kie-openai` (or `kie-xai`)
     - **Display name:** `Kie AI (OpenAI)` (or `Kie AI (xAI)`)
     - **Provider API:** **OpenAI Responses**
     - **Base URL:** `https://api.kie.ai/openai/v1` (or `https://api.kie.ai/xai/v1`)
     - **API key:** Paste your raw Kie AI API key
     - **Models:** Select models from the auto-fetched picker (or click **Fetch models**)
   - **For Anthropic Claude models:**
     - **Provider ID:** `kie-anthropic`
     - **Display name:** `Kie AI (Anthropic)`
     - **Provider API:** **Anthropic Messages**
     - **Base URL:** `https://api.kie.ai/anthropic/v1`
     - **API key:** Leave empty and add a custom header `Authorization` set to `Bearer <your-kie-api-key>` under **Headers** (entering a value in **API key** sends `x-api-key` rather than `Authorization: Bearer`; alternatively, set `options.authToken` in global `~/.config/kilo/kilo.json` as shown in the **CLI** tab)
     - **Models:** Add exact model IDs from `GET https://api.kie.ai/anthropic/v1/models` (for example, `claude-sonnet-4-6` or any active ID returned by your account's listing)
4. Click **Submit** to save, then pick your configured model in the model selector.

For token limits, reasoning variants, or modalities, edit your global `kilo.json` directly as shown in the **CLI** tab or in [Custom Models](/docs/code-with-ai/agents/custom-models).

{% /tab %}
{% tab label="CLI" %}

1. Export your Kie AI API key in your shell profile:

```bash
export KIE_API_KEY="your-kie-api-key"
```

2. Declare the custom providers in your global config file (`~/.config/kilo/kilo.json`). Global config is trusted to resolve `{env:KIE_API_KEY}` for `authToken` while keeping secrets out of project files:

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "kie-openai": {
      "npm": "@ai-sdk/openai",
      "env": ["KIE_API_KEY"],
      "options": {
        "baseURL": "https://api.kie.ai/openai/v1"
      },
      "models": {
        "gpt-5.4": {
          "name": "GPT-5.4 (Kie AI)",
          "tool_call": true,
          "reasoning": true,
          "limit": {
            "context": 272000,
            "output": 128000
          }
        }
      }
    },
    "kie-anthropic": {
      "npm": "@ai-sdk/anthropic",
      "options": {
        "baseURL": "https://api.kie.ai/anthropic/v1",
        "authToken": "{env:KIE_API_KEY}"
      },
      "models": {
        "claude-sonnet-4-6": {
          "name": "Claude Sonnet 4.6 (Kie AI)",
          "tool_call": true,
          "reasoning": true,
          "limit": {
            "context": 200000,
            "output": 64000
          }
        }
      }
    }
  },
  "model": "kie-openai/gpt-5.4"
}
```

{% callout type="info" %}
Declare custom Kie AI providers and environment credentials (`{env:KIE_API_KEY}` or `env: ["KIE_API_KEY"]`) only in your trusted global configuration (`~/.config/kilo/kilo.json` or `KILO_CONFIG`), not in repository-committed `./kilo.json` files, so untrusted project configs cannot bind environment secrets to a project-controlled `baseURL`.
{% /callout %}

{% /tab %}
{% /tabs %}

## Live model discovery

Model availability and context limits evolve over time. Query the live catalog for each surface with your API key rather than relying on a static list:

```bash
# List OpenAI Responses models on Kie AI
curl -s -H "Authorization: Bearer $KIE_API_KEY" \
  https://api.kie.ai/openai/v1/models

# List Anthropic Messages models on Kie AI
curl -s -H "Authorization: Bearer $KIE_API_KEY" \
  https://api.kie.ai/anthropic/v1/models

# List xAI Responses models on Kie AI
curl -s -H "Authorization: Bearer $KIE_API_KEY" \
  https://api.kie.ai/xai/v1/models
```

Use the exact `id` (or `slug`) returned by the endpoint when adding entries under `provider.<id>.models`.

## Tips and notes

- **Declare `limit` on custom models:** Kilo Code defaults `limit.context` and `limit.output` to `0` for unlisted custom models. Setting accurate token limits from the `/models` response enables proper context-window tracking and compaction.
- **Native reasoning support:** Because `kie-openai` uses `@ai-sdk/openai` and `kie-anthropic` uses `@ai-sdk/anthropic`, setting `"reasoning": true` on a reasoning-capable model enables Kilo Code's native reasoning effort variants automatically.
- **Documentation:** See [docs.kie.ai](https://docs.kie.ai/) for full API documentation and rate-limit details.

## Troubleshooting

- **HTTP 401 on Anthropic models:** Verify that `kie-anthropic` authenticates with `Authorization: Bearer` (`options.authToken` in global `~/.config/kilo/kilo.json`, or a custom `Authorization: Bearer <key>` header with **API key** left empty in VS Code) rather than `options.apiKey` / `x-api-key`.
- **HTTP 404 or duplicated path:** Ensure `baseURL` ends at `/openai/v1`, `/anthropic/v1`, or `/xai/v1`. Do not append `/responses`, `/messages`, or `/chat/completions` to `baseURL`.
- **HTTP 422 model not supported:** Confirm the model ID comes from the matching protocol's `/models` endpoint (for example, OpenAI models must use `https://api.kie.ai/openai/v1` with **OpenAI Responses**, not `/v1/chat/completions`).

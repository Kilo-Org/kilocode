---
title: "Using GenMagic with Kilo Code"
description: "Connect Kilo Code to GenMagic's pay-as-you-go OpenAI-compatible gateway with one API key."
sidebar_label: GenMagic
---

# Using GenMagic With Kilo Code

[GenMagic](https://genmagic.co) provides a pay-as-you-go OpenAI-compatible API gateway at `https://genmagic.co/api/v1` covering coding and chat models alongside video, image, music, and text-to-speech endpoints, all paid from one prepaid balance.

## Before you begin

1. Create an account at [genmagic.co/get-api-key](https://genmagic.co/get-api-key) (no monthly subscription is needed).
2. Generate an API key in your GenMagic settings.
3. Check available model IDs on the [GenMagic model catalog](https://genmagic.co/models) or via `GET https://genmagic.co/api/v1/models`.

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) in Kilo Code and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the OpenAI-compatible configuration:
   - **Provider ID:** `genmagic`
   - **Display Name:** `GenMagic`
   - **Base URL:** `https://genmagic.co/api/v1`
   - **API Key:** Paste your GenMagic API key
4. Add one or more exact model IDs from `GET https://genmagic.co/api/v1/models` and save.

{% /tab %}
{% tab label="CLI" %}

Export your API key and add GenMagic as an OpenAI-compatible custom provider in your global config, `~/.config/kilo/kilo.json`. A project-level `kilo.json` cannot resolve `{env:...}` references, so keep the provider in the global file (see [Custom Models](/docs/code-with-ai/agents/custom-models)):

```bash
export GENMAGIC_API_KEY="your-genmagic-api-key"
```

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "genmagic": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "GenMagic",
      "options": {
        "baseURL": "https://genmagic.co/api/v1",
        "apiKey": "{env:GENMAGIC_API_KEY}"
      },
      "models": {
        "anthropic/claude-sonnet-5.6": {
          "name": "Claude Sonnet 5.6 (via GenMagic)",
          "tool_call": true,
          "limit": {
            "context": 1000000,
            "output": 128000
          }
        }
      }
    }
  }
}
```

Set `limit` for every model you add: Kilo Code uses it to track context usage and to compact long conversations. `GET https://genmagic.co/api/v1/models` lists each model's `context_length` and `max_output_tokens`.

{% /tab %}
{% /tabs %}

## Troubleshooting

- **401 Unauthorized:** Check that the key is active in [GenMagic settings](https://genmagic.co/app/settings). In VS Code, compare it with the key saved for the custom provider in the **Providers** tab; in the CLI, confirm `GENMAGIC_API_KEY` is set in the shell that starts Kilo Code.
- **402 Payment Required:** Check your balance at [genmagic.co/pricing](https://genmagic.co/pricing); failed requests are never charged.
- **Model not found:** Query `https://genmagic.co/api/v1/models` for the exact live `provider/model` ID.

{% callout type="note" %}
This documentation was contributed by the GenMagic team.
{% /callout %}

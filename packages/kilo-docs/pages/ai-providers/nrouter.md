---
title: "Using nRouter with Kilo Code"
description: "Connect Kilo Code to nRouter, a managed OpenAI-compatible LLM gateway, as a custom provider."
sidebar_label: nRouter
---

# Using nRouter With Kilo Code

nRouter is a managed LLM gateway. One OpenAI-compatible API key reaches models from OpenAI, Anthropic, Google, AWS Bedrock, Azure and open-weight providers, with per-key budgets, provider fallbacks and per-request cost tracking. Kilo Code connects to it as a custom OpenAI-compatible provider.

## Before you begin

1. Create an account at `nrouter.ai`.
2. Create an API key in the nRouter dashboard under **API Keys**. Keys start with `sk-nrouter-`.
3. Pick the model IDs you want from the [nRouter model catalog](https://nrouter.ai/models). Use models that support tool calling.

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `nrouter`
   - **Display name:** `nRouter`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://api.nrouter.ai/v1`
   - **API key:** your nRouter key
   - **Models:** select from the auto-fetched list. Kilo reads it from `https://api.nrouter.ai/v1/models`.
4. Click **Submit**. The nRouter models appear in the model picker.

{% /tab %}
{% tab label="CLI" %}

Set the key in your environment:

```bash
export NROUTER_API_KEY="sk-nrouter-..."
```

Then declare the provider in `~/.config/kilo/kilo.json` or `./kilo.json`:

```jsonc
{
  "provider": {
    "nrouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "nRouter",
      "env": ["NROUTER_API_KEY"],
      "options": {
        "baseURL": "https://api.nrouter.ai/v1",
      },
      "models": {
        "claude-sonnet-5-5": {
          "name": "Claude Sonnet 5.5",
        },
      },
    },
  },
  "model": "nrouter/claude-sonnet-5-5",
}
```

Set `limit.context` and `limit.output` for each model as described in [Custom Models](/docs/code-with-ai/agents/custom-models) so Kilo can manage context correctly.

{% /tab %}
{% /tabs %}

## Troubleshooting

- **Invalid API key:** Create a new key in the nRouter dashboard and update the provider.
- **Model not found:** Copy an exact model ID from `https://api.nrouter.ai/v1/models`.
- **Request rejected for budget:** nRouter enforces per-key budgets. Raise the key's limit in the dashboard.

{% callout type="note" %}
This documentation was contributed by an nRouter team member.
{% /callout %}

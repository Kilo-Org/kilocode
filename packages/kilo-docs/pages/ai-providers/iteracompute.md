---
title: "Using IteraCompute with Kilo Code"
description: "Configure IteraCompute in Kilo Code using its OpenAI-compatible AI gateway with automatic failover routing across 70+ models."
sidebar_label: IteraCompute
---

# Using IteraCompute With Kilo Code

[IteraCompute](https://iteracompute.com/) is an enterprise AI inference platform and multi-model API gateway providing access to 70+ language, coding, and multimodal models with automatic failover and tier-based routing. It exposes an OpenAI-compatible API at `https://api.iteracompute.com/v1`.

**Website:** [https://iteracompute.com/](https://iteracompute.com/)

## Before you begin

1. Create an account at [iteracompute.com](https://iteracompute.com/).
2. Generate an API key in the IteraCompute console.
3. Choose an exact model ID from the live [IteraCompute models catalog](https://iteracompute.com/models), or use `Auto` for managed routing across supported models.

## Configure Kilo Code

Until `iteracompute` is bundled as a built-in provider, configure it in Kilo Code using the **OpenAI Compatible** provider type (see also [Using OpenAI-Compatible Providers](/docs/ai-providers/openai-compatible)).

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the custom provider dialog:
   - **Provider ID** — `iteracompute`
   - **Display name** — `IteraCompute`
   - **Provider API** — **OpenAI Compatible**
   - **Base URL** — `https://api.iteracompute.com/v1`
   - **API Key** — your IteraCompute API key
   - **Model ID** — add `Auto` or specific model IDs such as `deepseek/deepseek-v4.1-flash`, `anthropic/claude-sonnet-5-5`, or `openai/gpt-6.2-sol`
4. Save the configuration and select the model in the provider picker.

{% /tab %}
{% tab label="CLI" %}

Define `iteracompute` in your `kilo.json` config file (`~/.config/kilo/kilo.json` or `./kilo.json`) and supply your key via `ITERACOMPUTE_API_KEY`:

```bash
export ITERACOMPUTE_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "iteracompute": {
      "npm": "@ai-sdk/openai-compatible",
      "models": {
        "Auto": {
          "name": "IteraCompute Auto",
          "limit": {
            "context": 1000000,
            "output": 128000,
          },
        },
        "deepseek/deepseek-v4.1-flash": {
          "name": "DeepSeek V4.1 Flash",
          "limit": {
            "context": 1048576,
            "output": 390000,
          },
        },
        "anthropic/claude-sonnet-5-5": {
          "name": "Claude Sonnet 5.5",
          "limit": {
            "context": 1000000,
            "output": 128000,
          },
        },
      },
      "options": {
        "apiKey": "{env:ITERACOMPUTE_API_KEY}",
        "baseURL": "https://api.iteracompute.com/v1",
      },
    },
  },
  "model": "iteracompute/Auto",
}
```

{% /tab %}
{% /tabs %}

## Tips and notes

- **OpenAI compatibility:** IteraCompute exposes Chat Completions and `/v1/models` at `https://api.iteracompute.com/v1`.
- **Live catalog:** Model availability, pricing, and context windows update frequently — check the [IteraCompute models page](https://iteracompute.com/models) or [IteraCompute documentation](https://iteracompute.com/docs) for exact IDs.

## Troubleshooting

- **Invalid API key:** Verify `ITERACOMPUTE_API_KEY` or create a fresh key in the IteraCompute console.
- **Model not found:** Use exact catalog IDs (for example `deepseek/deepseek-v4.1-flash` or `z-ai/glm-5.3`) or `Auto`.
- **Connection errors:** Confirm the base URL includes `/v1` (`https://api.iteracompute.com/v1`).

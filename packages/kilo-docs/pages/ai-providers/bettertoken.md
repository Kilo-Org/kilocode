---
title: "Using BetterToken with Kilo Code"
description: "Configure BetterToken in Kilo Code via its OpenAI-compatible or native Anthropic-compatible API endpoints."
sidebar_label: BetterToken
---

# Using BetterToken With Kilo Code

[BetterToken](https://bettertoken.ai/en/) is a paid multi-model AI API gateway (prepaid usage-based balance with optional monthly plans; no free tier) providing unified access to models from multiple providers under one API key.

BetterToken exposes both OpenAI-compatible (`/v1/chat/completions`) and native Anthropic Messages (`/v1/messages`) routes that work directly with Kilo Code's [Custom Provider](/docs/ai-providers/openai-compatible) support:

- **OpenAI-compatible base URL:** `https://bettertoken.ai/v1`
- **Anthropic Messages base URL (in Kilo Code):** `https://bettertoken.ai/v1` (Kilo appends `/messages` to target `https://bettertoken.ai/v1/messages`)

**Website:** [https://bettertoken.ai/en/](https://bettertoken.ai/en/)  
**Documentation:** [https://docs.bettertoken.ai/](https://docs.bettertoken.ai/)

## Before You Begin

1. Create an account and fund a prepaid balance (or choose an optional monthly plan) at [bettertoken.ai](https://bettertoken.ai/en/).
2. Generate an API key in your BetterToken dashboard.
3. Query the live catalog (`GET https://bettertoken.ai/v1/models`) or check [docs.bettertoken.ai](https://docs.bettertoken.ai/) for current model IDs and per-model pricing.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Configure the provider fields:
   - **Provider ID:** `bettertoken` (or `bettertoken-anthropic` for native Anthropic Messages)
   - **Display name:** `BetterToken`
   - **Provider API:** Select **OpenAI Compatible** or **Anthropic Messages**
   - **Base URL:** `https://bettertoken.ai/v1` (for both OpenAI-compatible and Anthropic Messages in Kilo Code)
   - **API key:** Your BetterToken API key
   - **Models:** Click **Fetch models** (for OpenAI-compatible) or enter live model IDs returned by `/v1/models`
4. Click **Submit** to save and select your model in the model picker.

{% /tab %}
{% tab label="CLI" %}

Export your BetterToken API key as an environment variable:

```bash
export BETTERTOKEN_API_KEY="your-api-key"
```

Add a custom provider entry to your `kilo.jsonc` configuration file.

**OpenAI-compatible endpoint (`https://bettertoken.ai/v1`):**

```jsonc
{
  "provider": {
    "bettertoken": {
      "npm": "@ai-sdk/openai-compatible",
      "env": ["BETTERTOKEN_API_KEY"],
      "models": {
        "<model-id>": {
          "name": "BetterToken Model",
          "limit": { "context": 128000, "output": 8192 },
        },
      },
      "options": {
        "baseURL": "https://bettertoken.ai/v1",
      },
    },
  },
}
```

**Native Anthropic Messages endpoint (`https://bettertoken.ai/v1`):**

```jsonc
{
  "provider": {
    "bettertoken-anthropic": {
      "npm": "@ai-sdk/anthropic",
      "env": ["BETTERTOKEN_API_KEY"],
      "models": {
        "<anthropic-model-id>": {
          "name": "BetterToken Claude Model",
          "limit": { "context": 200000, "output": 8192 },
        },
      },
      "options": {
        "baseURL": "https://bettertoken.ai/v1",
      },
    },
  },
}
```

Replace `<model-id>` (or `<anthropic-model-id>`) with an active model ID from your BetterToken catalog and adjust the example `limit` (`context` and `output`) values to match the selected model's actual limits. Then set `model` to `bettertoken/<model-id>` for the OpenAI-compatible provider or `bettertoken-anthropic/<anthropic-model-id>` for the native Anthropic Messages provider.

{% /tab %}
{% /tabs %}

## Verify the Connection

```bash
curl https://bettertoken.ai/v1/models \
  -H "Authorization: Bearer $BETTERTOKEN_API_KEY"
```

If the request returns the available model list, your API key and endpoint configuration are ready.

{% callout type="note" %}
This documentation page was contributed by the BetterToken team.
{% /callout %}

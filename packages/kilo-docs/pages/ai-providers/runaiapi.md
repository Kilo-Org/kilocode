---
title: "Using RunAIAPI with Kilo Code"
description: "Connect RunAIAPI to Kilo Code as an OpenAI-compatible provider with one API key."
sidebar_label: RunAIAPI
---

# Using RunAIAPI With Kilo Code

[RunAIAPI](https://runaiapi.com/) is an AI API gateway with an OpenAI-compatible endpoint, so it can be added to Kilo Code as a custom OpenAI-compatible provider. One API key and balance cover the models RunAIAPI serves.

**Website:** [https://runaiapi.com/](https://runaiapi.com/)

**Base URL:** `https://runaiapi.com/api/v1`

## Getting an API Key

1. **Sign up:** Create an account on the [RunAIAPI website](https://runaiapi.com/).
2. **Create a key:** Generate an API key from your account dashboard and keep it somewhere safe. Kilo sends it as a bearer token.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `runaiapi`
   - **Display name:** `RunAIAPI`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://runaiapi.com/api/v1`
   - **API key:** your RunAIAPI key
4. Kilo queries the `/models` endpoint under that base URL and lists the available models. Pick the ones you want, then click **Submit**.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable:

```bash
export RUNAIAPI_API_KEY=your-api-key
```

Then define the provider in your `kilo.json` config file (`~/.config/kilo/kilo.json` or `./kilo.json`). The `env` field is what tells Kilo to read the key from `RUNAIAPI_API_KEY`; without it, the exported variable is ignored:

```jsonc
{
  "provider": {
    "runaiapi": {
      "env": ["RUNAIAPI_API_KEY"],
      "models": {
        "your-model-id": {
          "name": "Your Model",
          "limit": { "context": 128000, "output": 4096 }
        }
      },
      "options": {
        "baseURL": "https://runaiapi.com/api/v1"
      }
    }
  }
}
```

Replace `your-model-id` with a model ID from the gateway, listed at `https://runaiapi.com/api/v1/models`, and set `limit` to that model's context and output sizes. Current pricing is published at [https://runaiapi.com/pricing.json](https://runaiapi.com/pricing.json). See the [OpenAI-compatible providers](/docs/ai-providers/openai-compatible) guide for the full custom provider format.

{% /tab %}
{% /tabs %}

## Tips and Notes

- **Anthropic endpoint:** RunAIAPI also exposes an Anthropic Messages endpoint at `https://runaiapi.com/api/v1/messages` for tools that speak that API.
- **Spend caps:** RunAIAPI supports per-key spend caps, which is a simple way to bound what a coding agent can spend.
- **Docs:** The provider documentation is at [https://runaiapi.com/docs](https://runaiapi.com/docs), with an OpenAPI spec at [https://runaiapi.com/openapi.json](https://runaiapi.com/openapi.json).

---
title: "Using Aniron with Kilo Code | OpenAI-Compatible AI Gateway"
description: "Connect Kilo Code to Aniron, an OpenAI-compatible AI gateway, with one API key."
sidebar_label: Aniron
---

# Using Aniron With Kilo Code

[Aniron](https://aniron.ai) is an AI inference gateway with an OpenAI-compatible API. Use it in Kilo Code as a custom OpenAI-compatible provider with the base URL `https://api.aniron.ai/v1` and your `ANIRON_API_KEY`.

**Website:** [https://aniron.ai](https://aniron.ai)

## Before you begin

1. Create an API key in the [Aniron portal](https://portal.aniron.ai). See the [quickstart](https://aniron.ai/docs/quickstart/).
2. Model IDs change, so browse the live list at the [model catalog](https://aniron.ai/models) (or the public price list at `https://portal-api.aniron.ai/v1/catalog`, or `GET https://api.aniron.ai/v1/models` with your key) instead of copying a model list.

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider** (see the [OpenAI Compatible](/docs/ai-providers/openai-compatible) page for details on each dialog field).
3. Set **Provider ID** to `aniron`, **Display name** to `Aniron`, and **Provider API** to **OpenAI Compatible**.
4. Set **Base URL** to `https://api.aniron.ai/v1` and paste your Aniron API key.
5. Click **Fetch models**, pick a model, and click **Submit**.

{% /tab %}
{% tab label="CLI" %}

```bash
export ANIRON_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "aniron": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Aniron",
      "env": ["ANIRON_API_KEY"],
      "options": { "baseURL": "https://api.aniron.ai/v1" },
      "models": {
        "aniron/llama-3.3-70b": { "name": "Llama 3.3 70B", "limit": { "context": 131072, "output": 16384 } },
      },
    },
  },
  "model": "aniron/aniron/llama-3.3-70b",
}
```

Aniron model IDs are prefixed with `aniron/` (for example `aniron/llama-3.3-70b`), so the full Kilo model reference is the provider key `aniron` followed by the Aniron model ID. If the doubled prefix is rejected, use the model ID exactly as it appears in the model picker after **Fetch models**. Aniron supports Chat Completions only, not the Responses API.

{% /tab %}
{% /tabs %}

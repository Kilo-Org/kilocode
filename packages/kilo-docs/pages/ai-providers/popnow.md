---
title: "Using PopNow with Kilo Code | Unified AI API"
description: "Configure PopNow in Kilo Code through its OpenAI-compatible API for Claude, GPT, Gemini, DeepSeek, Grok, Kimi, GLM, and Mistral models billed per token in USD."
keywords:
  - kilo code
  - popnow
  - ai gateway
  - ai provider
  - openai compatible
  - anthropic messages
  - claude
  - deepseek
  - gemini
sidebar_label: PopNow
---

# Using PopNow With Kilo Code

[PopNow](https://popnow.ai/) provides a unified API for Claude, GPT, Gemini, DeepSeek, Grok, Kimi, GLM, and Mistral chat models under a single API key, billed per token in USD with automatic refunds on failed or refused requests.

PopNow exposes an OpenAI-compatible endpoint at `https://api.popnow.ai/v1` (Chat Completions and Responses) as well as an Anthropic Messages endpoint at `https://api.popnow.ai/v1/messages`. You can connect PopNow to Kilo Code as a custom OpenAI-compatible provider.

**Website:** [https://popnow.ai/](https://popnow.ai/)
**Chat API Docs & Model Catalog:** [https://popnow.ai/docs/chat](https://popnow.ai/docs/chat)

## Getting an API Key

1. Sign in at [popnow.ai](https://popnow.ai/).
2. Open [API keys](https://popnow.ai/api/console/keys) and create a new key (prefixed with `sk-popnow-`).
3. Add funds to your prepaid API balance in [API billing](https://popnow.ai/api/console/billing).

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom of the provider list and click **Custom provider**.
3. Fill in the provider fields:
   - **Provider ID:** `popnow`
   - **Display name:** `PopNow`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://api.popnow.ai/v1`
   - **API key:** your `sk-popnow-...` API key
   - **Models:** click **Fetch models** to import available IDs from `/v1/models`, or enter model IDs manually (for example `anthropic/claude-sonnet-5.6/chat` or `deepseek/v4.1-flash/chat`).
4. Click **Submit**, then select a PopNow model from the model picker.

{% /tab %}
{% tab label="CLI" %}

Export your PopNow API key as an environment variable:

```bash
export POPNOW_API_KEY="sk-popnow-..."
```

Then configure a custom `popnow` provider in `~/.config/kilo/kilo.json` (or `./kilo.json`):

```jsonc
{
  "provider": {
    "popnow": {
      "npm": "@ai-sdk/openai-compatible",
      "env": ["POPNOW_API_KEY"],
      "options": {
        "baseURL": "https://api.popnow.ai/v1",
      },
      "models": {
        "anthropic/claude-sonnet-5.6/chat": {
          "name": "Claude Sonnet 5.6 (PopNow)",
          "cost": { "input": 1.6, "output": 8, "cache_read": 0.08, "cache_write": 2 },
          "limit": {
            "context": 1000000,
            "output": 128000,
          },
        },
        "deepseek/v4.1-flash/chat": {
          "name": "DeepSeek V4.1 Flash (PopNow)",
          "cost": { "input": 0.14, "output": 0.56, "cache_read": 0.004 },
          "limit": {
            "context": 1000000,
            "output": 384000,
          },
        },
        "google/gemini-3.8-flash/chat": {
          "name": "Gemini 3.8 Flash (PopNow)",
          "cost": { "input": 0.6375, "output": 3.1875, "cache_read": 0.06375 },
          "limit": {
            "context": 1000000,
            "output": 66000,
          },
        },
        "mistral/large-4.0/chat": {
          "name": "Mistral Large 4.0 (PopNow)",
          "cost": { "input": 0.9, "output": 2.7, "cache_read": 0.09 },
          "limit": {
            "context": 1000000,
            "output": 262000,
          },
        },
      },
    },
  },
  "model": "popnow/anthropic/claude-sonnet-5.6/chat",
}
```

{% /tab %}
{% /tabs %}

## Model ID Format

PopNow model IDs use the `publisher/model/chat` convention. Examples from the [PopNow Chat API catalog](https://popnow.ai/docs/chat):

- `anthropic/claude-sonnet-5.6/chat` — Claude Sonnet 5.6 (1M context)
- `anthropic/claude-opus-5.6/chat` — Claude Opus 5.6 (1M context)
- `openai/gpt-6.2-sol/chat` — GPT 6.2 Sol (922K context)
- `google/gemini-3.8-flash/chat` — Gemini 3.8 Flash (1M context)
- `deepseek/v4.1-flash/chat` — DeepSeek V4.1 Flash (1M context)
- `mistral/large-4.0/chat` — Mistral Large 4.0 (1M context)

## Tips and Notes

- Keep the full `publisher/model/chat` ID when specifying a PopNow model.
- You can also configure PopNow via `@ai-sdk/anthropic` with `baseURL: "https://api.popnow.ai/v1"` (`@ai-sdk/anthropic` appends `/messages`, targeting `https://api.popnow.ai/v1/messages`).
- Streaming, tool calling, and structured outputs (`response_format`) are supported across compatible models.

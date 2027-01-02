---
title: "Using GetAPI with Kilo Code"
description: "Configure GetAPI in Kilo Code via native OpenAI-compatible, OpenAI Responses, or Anthropic Messages endpoints with prompt caching pass-through."
sidebar_label: GetAPI
---

# Using GetAPI With Kilo Code

[GetAPI](https://getapi.pro/) is a unified USD pay-as-you-go AI API gateway (operated by Kaelis Technologies, S.L., Spain, EU) that exposes native OpenAI Chat Completions (`/v1/chat/completions`), OpenAI Responses (`/v1/responses`), and Anthropic Messages (`/v1/messages`) routes under one API key, preserving prompt caching and extended thinking. Every call returns `X-GetAPI-Generation-Id` so you can verify exact token counts, cache hits, and settled USD cost through `/v1/generation`.

- **OpenAI-compatible / Responses base URL:** `https://api.getapi.pro/v1`
- **Anthropic Messages base URL (in Kilo Code):** `https://api.getapi.pro/v1` (Kilo appends `/messages` to target `https://api.getapi.pro/v1/messages`)

- **Website:** [https://getapi.pro/](https://getapi.pro/)
- **Documentation:** [https://getapi.pro/docs/quickstart](https://getapi.pro/docs/quickstart)
- **Live pricing feed:** [https://getapi.pro/api/public/pricing.json](https://getapi.pro/api/public/pricing.json)

## Before You Begin

1. Create an account at [getapi.pro](https://getapi.pro/) and add credit (0% platform top-up fee, non-expiring USD balance).
2. Generate an API key in your GetAPI console.
3. Query the live model list (`GET https://api.getapi.pro/v1/models` with your key) or read the public unauthenticated feed at [pricing.json](https://getapi.pro/api/public/pricing.json) and [pricing.md](https://getapi.pro/pricing.md) for current canonical `vendor/model` IDs and USD rates.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Configure the provider fields:
   - **Provider ID:** `getapi` (or `getapi-anthropic` if you add a second custom provider for native Anthropic Messages)
   - **Display name:** `GetAPI`
   - **Provider API:** Select **OpenAI Compatible**, **OpenAI Responses**, or **Anthropic Messages** depending on the model family
   - **Base URL:** `https://api.getapi.pro/v1`
   - **API key:** Paste your GetAPI API key
   - **Models:** For **OpenAI Compatible** and **OpenAI Responses**, click **Fetch models** to auto-discover models from `/v1/models` (or add canonical IDs manually such as `openai/gpt-6.3-astra` or `deepseek/deepseek-v4-pro-0813`). For **Anthropic Messages**, **Fetch models** is disabled in Kilo Code, so add canonical model IDs manually (for example, `anthropic/claude-opus-5.6`).
4. Click **Submit** to save.

{% /tab %}
{% tab label="CLI" %}

Export your API key in your shell environment so secrets stay out of project config files:

```bash
export GETAPI_API_KEY="your-getapi-api-key"
```

Add GetAPI as a custom provider in `~/.config/kilo/kilo.json` (or `./kilo.json`). For native Anthropic Messages with prompt caching pass-through:

```jsonc
{
  "provider": {
    "getapi-anthropic": {
      "npm": "@ai-sdk/anthropic",
      "env": ["GETAPI_API_KEY"],
      "options": {
        "baseURL": "https://api.getapi.pro/v1",
      },
      "models": {
        "anthropic/claude-opus-5.6": {
          "name": "Claude Opus 5.6",
        },
      },
    },
  },
  "model": "getapi-anthropic/anthropic/claude-opus-5.6",
}
```

For OpenAI Chat Completions-compatible models (or switch `"npm"` to `"@ai-sdk/openai"` for native `/v1/responses`):

```jsonc
{
  "provider": {
    "getapi": {
      "npm": "@ai-sdk/openai-compatible",
      "env": ["GETAPI_API_KEY"],
      "options": {
        "baseURL": "https://api.getapi.pro/v1",
      },
      "models": {
        "openai/gpt-6.3-astra": {
          "name": "GPT-6.3 Astra",
        },
        "deepseek/deepseek-v4-pro-0813": {
          "name": "DeepSeek V4 Pro 0813",
        },
      },
    },
  },
}
```

Declare `cost` and `limit` inside each model entry using values from [pricing.json](https://getapi.pro/api/public/pricing.json) if you want Kilo Code's context gauge and spend tracker populated.

{% /tab %}
{% /tabs %}

## Tips

- **Keep native protocols separate:** Use `@ai-sdk/anthropic` (`Anthropic Messages`) for Claude models so `cache_control` blocks and extended thinking pass through without format translation. Use `@ai-sdk/openai` (`OpenAI Responses`) for Responses-native models.
- **Verify prompt caching:** Check `cache_read_input_tokens` or inspect the generation receipt (`GET https://api.getapi.pro/v1/generation?id=<X-GetAPI-Generation-Id>`) after repeated calls with a shared system prefix.
- **Do not double `/v1`:** Always enter `https://api.getapi.pro/v1` (not `/v1/messages` or `/v1/chat/completions`).

{% callout type="note" %}
This documentation was contributed by a GetAPI affiliate.
{% /callout %}

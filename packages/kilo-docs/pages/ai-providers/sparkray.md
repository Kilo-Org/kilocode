---
title: "Using SparkRay with Kilo Code | Unified AI Model API"
description: "Configure SparkRay in Kilo Code as an OpenAI-compatible or Anthropic Messages custom provider for frontier chat models with one API key."
sidebar_label: SparkRay
---

# Using SparkRay with Kilo Code

[SparkRay](https://sparkray.ai/) is a unified AI model API serving chat, reasoning, embedding, and multimodal models from multiple labs through one API key with direct USD pay-as-you-go metering.

SparkRay is not yet in Kilo Code's built-in provider catalog. Add it once as a custom provider, then select its models from the model picker.

**Website:** [https://sparkray.ai/](https://sparkray.ai/)

- **OpenAI-compatible Base URL:** `https://api.sparkray.ai/v1`
- **Anthropic Messages Base URL:** `https://api.sparkray.ai/v1`
- **Model discovery:** `GET https://api.sparkray.ai/v1/models`

## Before you begin

1. Create an account at [sparkray.ai](https://sparkray.ai/).
2. Generate an API key in [API Keys](https://sparkray.ai/console/keys).
3. Choose a chat model ID from the [SparkRay model directory](https://sparkray.ai/models) or `GET https://api.sparkray.ai/v1/models` (requires `Authorization: Bearer $SPARKRAY_API_KEY`). Chat model IDs use the `<vendor>/<model>/chat` format, for example:
   - `anthropic/claude-sonnet-5.6/chat`
   - `openai/gpt-6.2-sol/chat`
   - `google/gemini-3.8-flash/chat`
   - `deepseek/v4.1-flash/chat`

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom of the provider list and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `sparkray`
   - **Display name:** `SparkRay`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://api.sparkray.ai/v1`
   - **API key:** your SparkRay API key
   - **Models:** click **Fetch models** to import IDs from `/v1/models`, or enter chat model IDs manually.
4. Click **Submit**. Select a model in the picker as `sparkray/<vendor>/<model>/chat`, for example `sparkray/openai/gpt-6.2-sol/chat`.

Kilo Code stores your API key in its `auth.json` store. To configure token limits or tool calling flags, edit `kilo.json` as shown in the **CLI** tab or see [Custom Models](/docs/code-with-ai/agents/custom-models).

{% /tab %}
{% tab label="CLI" %}

Export your API key and declare the custom provider in `~/.config/kilo/kilo.json` or `./kilo.json`:

```bash
export SPARKRAY_API_KEY="your-sparkray-api-key"
```

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "sparkray": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "SparkRay",
      "env": ["SPARKRAY_API_KEY"],
      "options": {
        "baseURL": "https://api.sparkray.ai/v1",
      },
      "models": {
        "anthropic/claude-sonnet-5.6/chat": {
          "name": "Claude Sonnet 5.6",
          "tool_call": true,
          "limit": { "context": 1000000, "output": 65536 },
        },
        "openai/gpt-6.2-sol/chat": {
          "name": "GPT-6.2 Sol",
          "tool_call": true,
          "limit": { "context": 922000, "output": 128000 },
        },
        "google/gemini-3.8-flash/chat": {
          "name": "Gemini 3.8 Flash",
          "tool_call": true,
          "limit": { "context": 1048576, "output": 65535 },
        },
      },
    },
  },
  "model": "sparkray/openai/gpt-6.2-sol/chat",
}
```

Check the [SparkRay model directory](https://sparkray.ai/models) for current context and output limits. Kilo Code defaults unknown custom model limits to `0`, which disables automatic compaction.

{% /tab %}
{% /tabs %}

## Anthropic Messages endpoint

SparkRay also serves an Anthropic Messages endpoint at `https://api.sparkray.ai/v1/messages` using the same API key. To use Anthropic protocol features, add a custom provider with **Provider API** set to **Anthropic Messages** (or `"npm": "@ai-sdk/anthropic"` in `kilo.json`) and **Base URL** set to `https://api.sparkray.ai/v1`.

## Troubleshooting

- **401 Unauthorized:** Verify `SPARKRAY_API_KEY` is active and has chat permissions enabled in [API Keys](https://sparkray.ai/console/keys).
- **404 Not Found:** Set **Base URL** to `https://api.sparkray.ai/v1` without appending `/chat/completions` or `/messages`.
- **Model not found:** Use the exact case-sensitive `<vendor>/<model>/chat` ID from `GET https://api.sparkray.ai/v1/models` or the [OpenAI-compatible guide](https://sparkray.ai/developers/openai-compatible).
- **Context never compacts:** Set both `limit.context` and `limit.output` on custom model entries in `kilo.json`.

{% callout type="note" %}
This documentation was contributed by SparkRay, the provider it describes.
{% /callout %}

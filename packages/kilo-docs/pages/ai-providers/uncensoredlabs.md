---
title: "Using UncensoredLabs with Kilo Code | OpenAI-Compatible Inference"
description: "Configure UncensoredLabs in Kilo Code for abliterated and standard DeepSeek V4.1 Flash, GLM-5.3, Kimi K3.1 Pro, and MiniMax M3.1 Flash models."
sidebar_label: UncensoredLabs
---

# Using UncensoredLabs With Kilo Code

[UncensoredLabs](https://uncensoredlabs.dev/) is a privacy-first OpenAI- and Anthropic-compatible API gateway serving abliterated and standard open-weight frontier models (DeepSeek V4.1 Flash, GLM-5.3, Kimi K3.1 Pro, MiniMax M3.1 Flash) with zero prompt/response retention, anonymous Account Key or email signup, and pay-as-you-go token pricing.

**Website:** [https://uncensoredlabs.dev/](https://uncensoredlabs.dev/)

{% callout type="tip" %}
UncensoredLabs publishes its live model catalog (IDs, limits, capabilities, and pricing) at [uncensoredlabs.dev/v1/models](https://uncensoredlabs.dev/v1/models) and full API documentation at [uncensoredlabs.dev/docs](https://uncensoredlabs.dev/docs). Eligible new accounts receive a `$0.10` one-time signup trial credit with no credit card required.
{% /callout %}

## Before you begin

1. Create an account at [uncensoredlabs.dev/signup](https://uncensoredlabs.dev/signup) (email, OAuth, or anonymous Account Key).
2. Open **Dashboard → API Keys** ([uncensoredlabs.dev/dashboard/keys](https://uncensoredlabs.dev/dashboard/keys)) and generate an API key.
3. Choose a model ID from the live catalog at [uncensoredlabs.dev/models](https://uncensoredlabs.dev/models).

## Configure Kilo Code

UncensoredLabs exposes an OpenAI-compatible API at `https://uncensoredlabs.dev/v1` (as well as `/v1/responses` and Anthropic `/v1/messages`).

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Select **OpenAI Compatible** (or **UncensoredLabs** once available via the synced `models.dev` catalog).
3. Set **Base URL** to `https://uncensoredlabs.dev/v1`.
4. Paste your UncensoredLabs API key.
5. Choose a model ID such as `deepseek-v4.1-flash-1017-abliterated`, `glm-5.3-abliterated`, or `deepseek-v4.1-flash-fast`.

{% /tab %}
{% tab label="CLI" %}

Export your API key so the secret stays outside your project config:

```bash
export UNCENSOREDLABS_API_KEY="your-api-key"
```

Then configure UncensoredLabs in `~/.config/kilo/kilo.json` or `./kilo.json`:

```jsonc
{
  "provider": {
    "uncensoredlabs": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "UncensoredLabs",
      "options": {
        "baseURL": "https://uncensoredlabs.dev/v1",
        "apiKey": "{env:UNCENSOREDLABS_API_KEY}"
      },
      "models": {
        "deepseek-v4.1-flash-1017-abliterated": {
          "name": "DeepSeek V4.1 Flash 1017 Abliterated"
        },
        "glm-5.3-abliterated": {
          "name": "GLM-5.3 Abliterated"
        },
        "deepseek-v4.1-flash-fast": {
          "name": "DeepSeek V4.1 Flash 1017"
        }
      }
    }
  },
  "model": "uncensoredlabs/deepseek-v4.1-flash-1017-abliterated"
}
```

{% /tab %}
{% /tabs %}

## Available Models

All models support 1M context windows, streaming, tool calling, and reasoning (`GET https://uncensoredlabs.dev/v1/models`):

- `deepseek-v4.1-flash-1017-abliterated` — Abliterated DeepSeek V4.1 Flash 1017 (vision, tools, reasoning)
- `deepseek-v4.1-flash-abliterated-fast` — Fast abliterated DeepSeek V4.1 Flash 1017 (vision, tools, reasoning)
- `deepseek-v4.1-flash-fast` — Standard DeepSeek V4.1 Flash 1017 (vision, tools, reasoning)
- `glm-5.3-abliterated` — Abliterated GLM-5.3 flagship coding & reasoning model
- `glm-5.3-flash-abliterated` — Abliterated GLM-5.3 Flash (vision, tools, reasoning)
- `kimi-k3.1-pro-abliterated` — Abliterated Kimi K3.1 Pro (vision, tools, reasoning)
- `kimi-k3.1-pro` — Standard Kimi K3.1 Pro (vision, tools, reasoning)
- `minimax-m3.1-flash` — Standard MiniMax M3.1 Flash (vision, tools, reasoning)

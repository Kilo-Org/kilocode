---
title: "Using OutrCore with Kilo Code | Strict-ZDR OpenAI-Compatible Inference"
description: "Configure OutrCore in Kilo Code. Built-in OpenAI-compatible provider powered by dedicated GPUs with proof-carrying strict Zero Data Retention."
sidebar_label: OutrCore
---

# Using OutrCore With Kilo Code

[OutrCore](https://outrcore.com/cloud) serves quantized open-weight models on dedicated bare-metal GPUs with proof-carrying strict Zero Data Retention (ZDR) and an OpenAI-compatible API at `https://api.outrcore.com/v1`. Kilo Code inherits OutrCore from the [models.dev](https://models.dev/providers/outrcore) catalog as a **built-in provider**, uses the `outrcore` provider ID, and reads your API key from `OUTRCORE_API_KEY`.

**Website:** [https://outrcore.com/cloud](https://outrcore.com/cloud)

## Before you begin

1. Create an account and API key at [outrcore.com/cloud](https://outrcore.com/cloud).
2. Choose a model ID available on your account (`https://api.outrcore.com/v1/models`).

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Click **Connect provider**, search for **OutrCore**, and select it.
3. Paste your `OUTRCORE_API_KEY`.
4. Pick a model from the list (recommended: `qwen/qwen3.8-27b`).

{% /tab %}
{% tab label="CLI" %}

**Recommended:** connect interactively so the API key is stored in Kilo's `auth.json` store:

```bash
kilo auth login --provider outrcore
```

Or configure `OUTRCORE_API_KEY` in your environment and reference a model in `provider-id/model-id` form in `~/.config/kilo/kilo.json` or `./kilo.json`:

```bash
export OUTRCORE_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "outrcore": {
      "env": ["OUTRCORE_API_KEY"],
    },
  },
  "model": "outrcore/qwen/qwen3.8-27b",
}
```

{% /tab %}
{% /tabs %}

## Supported models

| Model ID | Context Window | Input / Cache Read / Output (per 1M tokens) |
|---|---|---|
| `outrcore/qwen/qwen3.8-27b` | 262,144 | $0.05 / $0.012 / $1.25 |
| `outrcore/ornith-ai/Ornith-1.5-35B-A3B` | 131,072 | $0.15 / $0.02 / $0.75 |
| `outrcore/thinkingmachines/Inkling-2-Mini` | 131,072 | $0.08 / $0.015 / $0.50 |

## OpenAI compatibility

Kilo Code connects to OutrCore through `https://api.outrcore.com/v1`. If you add OutrCore manually before catalog refresh, choose the [OpenAI Compatible](/docs/ai-providers/openai-compatible) provider with base URL `https://api.outrcore.com/v1` and model ID `qwen/qwen3.8-27b`.

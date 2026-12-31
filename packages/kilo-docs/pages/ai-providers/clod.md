---
title: "Using CLōD with Kilo Code | OpenAI-Compatible AI Gateway"
description: "Configure CLōD in Kilo Code to access frontier coding models (DeepSeek, Kimi, Seed, GLM, MiniMax) and free tool-calling models over an OpenAI-compatible API."
sidebar_label: CLōD
---

# Using CLōD With Kilo Code

[CLōD](https://clod.io) is an OpenAI-compatible AI gateway at `https://api.clod.io/v1` serving frontier coding and reasoning models alongside 3 free tool-calling models (`clod/gemma-4-31b-it`, `clod/qwen3p5-9b`, and `clod/trinity-mini` — 50 requests/day and 200K tokens/day with no card required).

**Website:** [https://clod.io](https://clod.io)  
**Documentation:** [https://clod.io/docs](https://clod.io/docs)

## Before you begin

1. Create an account and generate an API key at [app.clod.io](https://app.clod.io).
2. Browse live model IDs, context windows, and pricing at [app.clod.io/models.json](https://app.clod.io/models.json).

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**, then set **Provider API** to **OpenAI Compatible**. Once CLōD is in the models.dev catalog, you can instead click **Show more providers** and select **CLōD**.
3. Set the **Base URL** to `https://api.clod.io/v1`.
4. Paste your CLōD API key.
5. Enter a model ID such as `clod/deepseek-v4p1-flash` (or `clod/gemma-4-31b-it` for the free tier).

{% /tab %}
{% tab label="CLI" %}

Set `CLOD_API_KEY` in your environment and configure an OpenAI-compatible provider entry in `~/.config/kilo/kilo.json` or `./kilo.json`. The example reads the key through the provider-level `"env"` field, which works in both global and project config (`{env:CLOD_API_KEY}` inside `apiKey` only resolves in trusted config such as the global `~/.config/kilo/kilo.json`):

```bash
export CLOD_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "clod": {
      "npm": "@ai-sdk/openai-compatible",
      "env": ["CLOD_API_KEY"],
      "options": {
        "baseURL": "https://api.clod.io/v1"
      },
      "models": {
        "clod/deepseek-v4p1-flash": {
          "name": "DeepSeek V4.1 Flash",
          "limit": { "context": 1000000, "output": 32768 }
        },
        "clod/gemma-4-31b-it": {
          "name": "Gemma 4 31B IT (Free)",
          "limit": { "context": 256000, "output": 32000 }
        }
      }
    }
  },
  "model": "clod/clod/deepseek-v4p1-flash"
}
```

{% /tab %}
{% /tabs %}

## Selected models

| Model ID | Context Window | Max Output | Input / Cache Read / Output (per 1M tokens) |
|---|---|---|---|
| `clod/deepseek-v4p1-flash` | 1,000,000 | 32,768 | $0.30 / $0.006 / $1.20 |
| `clod/deepseek-v4-1-flash-economy-261017` | 1,048,576 | 393,216 | $0.24 / $0.005 / $0.96 |
| `clod/kimi-k3p1-pro` | 1,048,576 | 32,768 | $2.00 / $0.20 / $10.00 |
| `clod/seed-2-0-code-preview-260328` | 262,144 | 131,072 | $1.00 / $0.20 / $6.00 |
| `clod/glm-5-4-261123` | 1,048,576 | 131,072 | $1.40 / $0.26 / $4.40 |
| `clod/minimax-m4` | 1,048,576 | 131,072 | $0.80 / $0.05 / $3.10 |
| `clod/gemma-4-31b-it` | 256,000 | Default | Free tier (50 req/day, 200K tok/day) |
| `clod/qwen3p5-9b` | 256,000 | Default | Free tier (50 req/day, 200K tok/day) |
| `clod/trinity-mini` | 128,000 | Default | Free tier (50 req/day, 200K tok/day) |

## OpenAI compatibility

CLōD exposes a standard OpenAI-compatible Chat Completions endpoint at `https://api.clod.io/v1` with automatic prefix caching and tool calling support. See the [OpenAI Compatible](/docs/ai-providers/openai-compatible) guide for advanced base URL and header options.

---
title: "Using WorldRouter with Kilo Code"
description: "Connect Kilo Code to WorldRouter, a pay-as-you-go AI gateway serving Claude, GPT, Gemini, DeepSeek, GLM, Kimi, and MiniMax models behind one API key."
sidebar_label: WorldRouter
---

# Using WorldRouter with Kilo Code

[WorldRouter](https://worldrouter.ai) is a pay-as-you-go AI gateway providing one API key across 60+ models from Anthropic, OpenAI, Google, DeepSeek, Zhipu (GLM), Moonshot (Kimi), MiniMax, and other labs (`100 credits = $1.00 USD`, with no subscription and no free tier). It serves an OpenAI-compatible API at `https://inference-api.worldrouter.ai/v1` (`POST /v1/chat/completions` and `GET /v1/models`) as well as an Anthropic-compatible Messages endpoint (`POST /v1/messages`) at the same base URL.

**Website:** [https://worldrouter.ai](https://worldrouter.ai)

## Before you begin

1. Create an account at [worldrouter.ai](https://worldrouter.ai) and top up credits in the [dashboard](https://worldrouter.ai/dashboard).
2. Create an API key on the [API Keys page](https://worldrouter.ai/dashboard/api-keys).
3. Choose the model IDs you want from the live [WorldRouter model catalog](https://worldrouter.ai/models). Model availability, context windows, and per-token pricing change over time, so check the live catalog rather than relying on a static list.

## Configure Kilo Code

WorldRouter is not a built-in Kilo provider preset yet, so configure it as a custom provider either in the VS Code UI or in `kilo.jsonc`.

{% tabs %}
{% tab label="VS Code" %}

1. Open **Settings** (gear icon) and select the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `worldrouter`
   - **Display name:** `WorldRouter`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://inference-api.worldrouter.ai/v1`
   - **API key:** your WorldRouter API key
4. Select models from the auto-fetched list (`GET /v1/models` requires a valid API key) or enter exact model IDs manually, then click **Submit**.

For native Anthropic Messages routing on Claude models (preserving prompt caching, extended thinking, and native tool calling), declare `provider.worldrouter` in `kilo.jsonc` as shown in the **CLI** tab.

{% /tab %}
{% tab label="CLI" %}

Declare `worldrouter` in `~/.config/kilo/kilo.jsonc` (global) or `./kilo.jsonc` (project). The CLI, VS Code extension, and JetBrains plugin all read these files.

Export your key in the environment so the secret is not written to a config file:

```bash
export WORLDROUTER_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "worldrouter": {
      "name": "WorldRouter",
      "npm": "@ai-sdk/openai-compatible",
      "env": ["WORLDROUTER_API_KEY"],
      "options": {
        "baseURL": "https://inference-api.worldrouter.ai/v1",
      },
      "models": {
        "claude-sonnet-5-5": {
          "name": "Claude Sonnet 5.5",
          // Route Claude through the native Anthropic Messages endpoint (/v1/messages).
          "provider": { "npm": "@ai-sdk/anthropic" },
          "limit": { "context": 1000000, "output": 128000 },
        },
        "claude-opus-5-5": {
          "name": "Claude Opus 5.5",
          "provider": { "npm": "@ai-sdk/anthropic" },
          "limit": { "context": 1000000, "output": 128000 },
        },
        "gpt-6.2-sol": {
          "name": "GPT-6.2 Sol",
          "limit": { "context": 1000000, "output": 32000 },
        },
        "deepseek-v4-pro": {
          "name": "DeepSeek V4 Pro",
          "limit": { "context": 1000000, "output": 32000 },
        },
        "glm-5.3": {
          "name": "GLM-5.3",
          "limit": { "context": 1000000, "output": 32000 },
        },
        "kimi-k3": {
          "name": "Kimi K3",
          "limit": { "context": 1000000, "output": 32000 },
        },
      },
    },
  },
  "model": "worldrouter/claude-sonnet-5-5",
}
```

Then select any `worldrouter/<model-id>` entry in the model picker, or change `"model"` in `kilo.jsonc`.

- Setting `"provider": { "npm": "@ai-sdk/anthropic" }` on Claude entries tells Kilo to call `POST /v1/messages` with the configured `baseURL` and key, keeping native prompt caching, thinking blocks, and tool calls intact. Non-Claude entries use the provider-level `@ai-sdk/openai-compatible` adapter (`POST /v1/chat/completions`).
- Export `WORLDROUTER_API_KEY` in the shell where `kilo` (or VS Code) is launched.

{% /tab %}
{% /tabs %}

## Adding more models

Add any chat model ID from [worldrouter.ai/models](https://worldrouter.ai/models) under `provider.worldrouter.models`. See [Custom Models](/docs/code-with-ai/agents/custom-models) for full model schema options.

- Always include `limit.context` and `limit.output` so Kilo's context gauge and auto-compaction work accurately.
- On the OpenAI-compatible path (`@ai-sdk/openai-compatible`), Kilo caps per-request output tokens at `32,000` by default unless `KILO_EXPERIMENTAL_OUTPUT_TOKEN_MAX` is set. Claude models routed via `@ai-sdk/anthropic` can request their full `limit.output` on normal requests.
- Kilo defaults `cost` to zero for custom models; if you want local spend tracking in Kilo, add `cost` in USD per million tokens from the [model catalog](https://worldrouter.ai/models) or check live usage in the [WorldRouter dashboard](https://worldrouter.ai/dashboard).

## Troubleshooting

- **`Model not found: worldrouter/...`**: `kilo.jsonc` failed schema validation or was not loaded. Run `kilo debug config` to verify `worldrouter` is registered under `provider`.
- **401 Unauthorized**: Verify your API key and confirm `WORLDROUTER_API_KEY` is exported in the environment Kilo was started from (`GET /v1/models` also requires authentication).
- **402 Payment Required**: Your prepaid credit balance is exhausted. Top up credits in the [WorldRouter dashboard](https://worldrouter.ai/dashboard).

{% callout type="note" %}
This documentation was contributed by WorldRouter, the provider it describes.
{% /callout %}

---
title: "Using BullModel with Kilo Code | Unified LLM Gateway"
description: "Connect Kilo Code to BullModel's OpenAI-compatible and Anthropic-compatible gateway for Claude, GPT, Gemini, DeepSeek, and Qwen models with one API key."
keywords:
  - kilo code
  - bullmodel
  - ai gateway
  - ai provider
  - openai compatible
  - anthropic messages
  - claude
  - deepseek
sidebar_label: BullModel
---

# Using BullModel With Kilo Code

[BullModel](https://www.bullmodel.com/) is a unified OpenAI-compatible and Anthropic-compatible LLM API gateway. It serves mainstream OpenAI, Anthropic, Google Gemini, DeepSeek, and Qwen models through a single API key and pay-as-you-go wallet.

BullModel is not in Kilo Code's built-in provider catalog. Add it once as a custom provider, then select its models like any other provider.

**Website:** [https://www.bullmodel.com/](https://www.bullmodel.com/)

- **OpenAI-compatible Base URL:** `https://api.bullmodel.com/v1`
- **Anthropic Messages Base URL:** `https://api.bullmodel.com` (without `/v1`)
- **Model discovery:** `GET https://api.bullmodel.com/v1/models`

## Before you begin

1. Create an account at [bullmodel.com](https://www.bullmodel.com/) and sign in to the [console](https://www.bullmodel.com/console/dashboard).
2. Create an API token starting with `sk-` on the API tokens page. The default **Standard** group can call the full model catalog.
3. Choose the exact, case-sensitive model ID from the [BullModel models page](https://www.bullmodel.com/models/) or the models endpoint. Example model IDs include:
   - `claude-sonnet-4-6`
   - `gpt-5`
   - `deepseek-v3.2`
   - `gemini-2.5-pro`

List the models available to your token:

```bash
curl https://api.bullmodel.com/v1/models \
  -H "Authorization: Bearer $BULLMODEL_API_KEY"
```

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom of the provider list and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `bullmodel`
   - **Display name:** `BullModel`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://api.bullmodel.com/v1`
   - **API key:** your `sk-` token
   - **Models:** click **Fetch models** to import the list from `/v1/models`, or add model IDs manually.
4. Click **Submit**. Select a BullModel model in the model picker as `bullmodel/<model-id>`, for example `bullmodel/claude-sonnet-4-6`.

Kilo Code stores the API key in its `auth.json` credential store. For model limits, reasoning flags, or variants, edit the provider in `kilo.json` as shown in the **CLI** tab or in [Custom Models](/docs/code-with-ai/agents/custom-models).

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable and declare the provider in `~/.config/kilo/kilo.json` (or `./kilo.json`):

```bash
export BULLMODEL_API_KEY="sk-your-key"
```

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "bullmodel": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "BullModel",
      "env": ["BULLMODEL_API_KEY"],
      "options": {
        "baseURL": "https://api.bullmodel.com/v1",
      },
      "models": {
        "claude-sonnet-4-6": {
          "name": "Claude Sonnet 4.6",
          "tool_call": true,
          "limit": { "context": 1000000, "output": 128000 },
        },
        "gpt-5": {
          "name": "GPT-5",
          "tool_call": true,
          "limit": { "context": 400000, "output": 128000 },
        },
        "deepseek-v3.2": {
          "name": "DeepSeek V3.2",
          "tool_call": true,
          "limit": { "context": 131072, "output": 65536 },
        },
        "gemini-2.5-pro": {
          "name": "Gemini 2.5 Pro",
          "tool_call": true,
          "limit": { "context": 1048576, "output": 65536 },
        },
      },
    },
  },
  "model": "bullmodel/claude-sonnet-4-6",
}
```

The `limit` values above are examples. Check BullModel's live catalog for the current context and output limits and adjust them for the models you use. Kilo Code defaults an unknown custom model's limits to `0`, which disables automatic compaction and context tracking.

{% /tab %}
{% /tabs %}

## Anthropic Messages endpoint

BullModel also exposes an Anthropic Messages API at `https://api.bullmodel.com` for Claude models. Use the root domain without `/v1` — the Anthropic SDK and Kilo Code append `/v1/messages` themselves.

In the VS Code custom provider dialog, choose **Anthropic Messages** as the **Provider API** and enter `https://api.bullmodel.com` as the **Base URL**. For the CLI, configure a separate provider:

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "bullmodel-anthropic": {
      "npm": "@ai-sdk/anthropic",
      "name": "BullModel (Anthropic)",
      "env": ["BULLMODEL_API_KEY"],
      "options": {
        "baseURL": "https://api.bullmodel.com",
      },
      "models": {
        "claude-sonnet-4-6": {
          "name": "Claude Sonnet 4.6",
          "tool_call": true,
          "limit": { "context": 1000000, "output": 128000 },
        },
      },
    },
  },
  "model": "bullmodel-anthropic/claude-sonnet-4-6",
}
```

The Anthropic endpoint accepts the same BullModel API token as `x-api-key` or `Authorization: Bearer`. For most models, the OpenAI-compatible configuration above is the simplest option; use the Anthropic Messages endpoint when you specifically need Anthropic protocol behavior.

## Model discovery and pricing

- **Model discovery:** BullModel supports standard model enumeration at `GET https://api.bullmodel.com/v1/models`. In the VS Code custom provider dialog, **Fetch models** queries this endpoint and lets you select models.
- **Pricing:** BullModel bills pay-as-you-go per million tokens from your wallet, with separate input, output, and prompt-cache rates. See the [BullModel models page](https://www.bullmodel.com/models/) for current prices.
- **Cost tracking in Kilo Code:** Custom models default to zero cost in Kilo Code's spend estimates. Set `cost` (per million tokens) and `limit` on each model definition if you want accurate estimates — see [Custom Models](/docs/code-with-ai/agents/custom-models).
- **Companion MCP server:** BullModel publishes an open-source MCP server, [BullModel/bullmodel-mcp](https://github.com/BullModel/bullmodel-mcp) (`bullmodel-mcp` on npm and PyPI), for querying live model pricing and capabilities.

## Troubleshooting

- **401 Invalid token:** Verify the API token is copied correctly and starts with `sk-`. Create a new token if needed.
- **404 or path errors:** Use `https://api.bullmodel.com/v1` for the OpenAI-compatible provider, and `https://api.bullmodel.com` without `/v1` for the Anthropic Messages provider. Do not include `/chat/completions` in the base URL.
- **Model not found:** Copy the model ID exactly from the models endpoint or models page. IDs are case-sensitive.
- **Model missing from the picker:** Click **Fetch models** in VS Code, or add the model under `provider.bullmodel.models` in `kilo.json`. Run `kilo models` to confirm the provider and model are registered.
- **Tool calls not working:** Set `"tool_call": true` on the model definition in `kilo.json`.
- **Context never compacts:** Set `limit.context` and `limit.output` on the custom model definition. Both default to `0` for custom models not in the catalog.
- **402 or 403 errors:** Check your BullModel wallet balance, token quota, model allowlist, and IP restrictions in the console.

---
title: "Using IteraCompute with Kilo Code | Unified OpenAI & Anthropic Gateway"
description: "Configure IteraCompute in Kilo Code. Built-in provider with one API key for frontier and open-weight models via OpenAI- and Anthropic-compatible APIs."
sidebar_label: IteraCompute
---

# Using IteraCompute With Kilo Code

[IteraCompute](https://iteracompute.com/) is a unified LLM API gateway providing frontier and open-weight models—including Claude, GPT, Gemini, DeepSeek, GLM, and Kimi—through OpenAI-compatible and native Anthropic Messages endpoints. Kilo Code ships it as a **built-in provider** from `models.dev`, using the `iteracompute` provider ID and reading your API key from `ITERACOMPUTE_API_KEY`.

**Website:** [https://iteracompute.com/](https://iteracompute.com/)

{% callout type="tip" %}
IteraCompute also maintains tool integration guides at [iteracompute.com/integrations/](https://iteracompute.com/integrations/) (including [OpenCode](https://iteracompute.com/integrations/opencode/) and [Roo Code](https://iteracompute.com/integrations/roo-code/)) and a live model catalog at [iteracompute.com/models/](https://iteracompute.com/models/).
{% /callout %}

## Before you begin

1. Create an account and sign in at [platform.iteracompute.com](https://platform.iteracompute.com/sign-up).
2. Open **API Keys** in the console and create a new API key, then copy it immediately.
3. Review current model IDs, context limits, and pricing in the [live catalog](https://iteracompute.com/models/) or via `GET https://api.iteracompute.com/v1/models`.

## Configure Kilo Code

IteraCompute is a **built-in provider** in Kilo Code, so you can connect directly with your API key without manual custom-provider setup.

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Click **Connect provider**, search for **IteraCompute**, and select it. If you do not see it immediately, expand **Show more providers**.
3. Paste your IteraCompute API key.
4. Choose a model from the picker (for example `deepseek/deepseek-v4.1-flash` or `anthropic/claude-sonnet-5-5`).

Credentials are saved in Kilo's `auth.json` store.

{% /tab %}
{% tab label="CLI" %}

**Recommended:** connect interactively so your key is stored in Kilo's `auth.json` store, shared with the VS Code extension.

1. In the TUI, open the model picker with `/models`, press **Ctrl + A** to connect a provider, choose **IteraCompute**, and paste your API key.
2. Or authenticate from the shell:

```bash
kilo auth login --provider iteracompute
```

Then select a model in the picker or set a default model using `provider-id/model-id`:

```jsonc
{
  "model": "iteracompute/deepseek/deepseek-v4.1-flash",
}
```

**Manual configuration (optional):** keep the API key in an environment variable and declare the provider in `~/.config/kilo/kilo.json` or `./kilo.json`:

```bash
export ITERACOMPUTE_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "iteracompute": {
      "env": ["ITERACOMPUTE_API_KEY"],
    },
  },
  "model": "iteracompute/deepseek/deepseek-v4.1-flash",
}
```

{% /tab %}
{% /tabs %}

## Model naming

IteraCompute model IDs keep their vendor prefix (`vendor/model`), so a full reference in Kilo Code has three segments: `iteracompute/<vendor>/<model>`. For example:

```jsonc
{
  "model": "iteracompute/deepseek/deepseek-v4.1-flash",
}
```

```jsonc
{
  "model": "iteracompute/anthropic/claude-sonnet-5-5",
}
```

```jsonc
{
  "model": "iteracompute/openai/gpt-6-astra",
}
```

```jsonc
{
  "model": "iteracompute/z-ai/glm-5.3-flash",
}
```

Agentic coding workflows rely on tool calling; choose catalog models that advertise tool-calling support.

## OpenAI & Anthropic compatibility

- **OpenAI-compatible API:** `https://api.iteracompute.com/v1` (supports `/v1/chat/completions`, `/v1/responses`, and `/v1/models`). Keep the trailing `/v1` if you also configure IteraCompute manually as an [OpenAI Compatible](/docs/ai-providers/openai-compatible) provider.
- **Native Anthropic Messages API:** `https://api.iteracompute.com` (serves `POST /v1/messages` with 5-minute and 1-hour prompt caching passthrough for Anthropic-compatible clients).

## Tips and notes

- **Model list:** The built-in picker syncs from the [models.dev](https://models.dev/providers/iteracompute) catalog. Check `GET https://api.iteracompute.com/v1/models` if you want to verify newly added models available to your key.
- **Model selection:** Use fast open-weight models like `iteracompute/deepseek/deepseek-v4.1-flash` or `iteracompute/z-ai/glm-5.3-flash` for rapid iteration, and frontier models such as `iteracompute/anthropic/claude-sonnet-5-5`, `iteracompute/anthropic/claude-opus-5-5`, or `iteracompute/openai/gpt-6-astra` for complex architecture and debugging.
- **Pricing and plans:** IteraCompute supports pay-as-you-go billing and monthly token plans. See [IteraCompute pricing](https://iteracompute.com/pricing/) for current rates.

## Troubleshooting

- **Invalid API key (401):** Create or verify your key in the IteraCompute console, then reconnect via `/connect` or `kilo auth login --provider iteracompute` (or update `ITERACOMPUTE_API_KEY`).
- **Model not found (404):** Copy the exact model ID from the picker or `/v1/models`, including its vendor prefix (for example `deepseek/deepseek-v4.1-flash`), and verify your key's model allowlist.
- **Provider not visible:** Refresh the provider catalog in Kilo Code and expand **Show more providers**.
- **Rate limit or allowance (429):** Check your active plan tokens or pay-as-you-go wallet balance in the IteraCompute console.

---
title: "Using Uttapen with Kilo Code"
description: "Connect Kilo Code to Uttapen, an OpenAI-compatible gateway to 400+ models, with one API key."
sidebar_label: Uttapen
---

# Using Uttapen With Kilo Code

Uttapen is an OpenAI-compatible gateway to 400+ models from OpenAI, Anthropic, Google, DeepSeek and more, with one API key and a prepaid wallet. Once Uttapen is in the [models.dev](https://models.dev) provider catalog, Kilo Code lists it as the `uttapen` provider and reads your API key from `UTTAPEN_API_KEY`. Until then, add it as a custom provider as shown below.

**Website:** [https://uttapen.com/en](https://uttapen.com/en)

## Getting an API Key

1. Sign in at [uttapen.com](https://uttapen.com/en) and add credit to your wallet.
2. Create an API key. Keys start with `sk-up-`. See [Authentication](https://uttapen.com/en/docs/authentication) for details.
3. Pick a model ID from the public catalog at `https://api.uttapen.com/v1/models`. Model IDs use the `vendor/model` format, for example `openai/gpt-5.5`.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Choose **Uttapen** and enter your API key. If it is not visible, click **Show more providers**.
3. Select a model in the model picker.

If Uttapen is not in your provider list yet, add it as a custom provider:

1. In the **Providers** tab, scroll to the bottom and click **Custom provider**.
2. Set **Provider ID** to `uttapen` and **Display name** to `Uttapen`.
3. Set **Provider API** to **OpenAI Compatible**.
4. Set **Base URL** to `https://api.uttapen.com/v1` and paste your API key.
5. Select the models you want from the auto-fetched list, then click **Submit**.

See [OpenAI Compatible](/docs/ai-providers/openai-compatible) for more on custom providers.

{% /tab %}
{% tab label="CLI" %}

**Method 1 — `/connect`**

Run `kilo`, then use the `/connect` command, select **Uttapen**, and paste your API key when prompted. If **Uttapen** is not in the `/connect` list yet, use Method 2 instead:

```bash
kilo
# then, inside Kilo, run:
/connect
```

**Method 2 — config file**

Set the API key as an environment variable:

```bash
export UTTAPEN_API_KEY="your-api-key"
```

Then declare the provider in your `kilo.json` file (`~/.config/kilo/kilo.json` or `./kilo.json`). This also works when Uttapen is not in your provider list yet:

```jsonc
{
  "provider": {
    "uttapen": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Uttapen",
      "env": ["UTTAPEN_API_KEY"],
      "options": {
        "baseURL": "https://api.uttapen.com/v1",
      },
      "models": {
        "openai/gpt-5.5": {
          "name": "GPT-5.5",
          "limit": { "context": 1050000, "output": 128000 },
        },
        "anthropic/claude-sonnet-5.5": {
          "name": "Claude Sonnet 5.5",
          "limit": { "context": 1000000, "output": 128000 },
        },
      },
    },
  },
  "model": "uttapen/openai/gpt-5.5",
}
```

{% /tab %}
{% /tabs %}

## Common Models

Uttapen serves models from many vendors under one key. A few examples:

- `openai/gpt-5.5`
- `anthropic/claude-sonnet-5.5`
- `google/gemini-3.1-pro-preview`
- `deepseek/deepseek-v4.1-flash`
- `uttapen/tuta`, `uttapen/rivan` and `uttapen/piko` are Uttapen's own routing models, from strongest to fastest.

The catalog changes often. Check `https://api.uttapen.com/v1/models` for the current list instead of relying on this page.

## Tips and Notes

- Uttapen uses the OpenAI-compatible chat completions API at `https://api.uttapen.com/v1`, with streaming, tool calling, vision and structured output.
- Billing is prepaid. Requests fail with a payment error when the wallet is empty, so top up before long sessions.
- Agentic coding needs a model with tool calling. Each entry in the model catalog lists its `supported_parameters`.
- See the [Uttapen docs](https://uttapen.com/en/docs) for rate limits, error codes and reasoning options.

## Troubleshooting

- **Invalid API key:** Create a new key in your Uttapen account, then reconnect with `/connect` (if Uttapen is listed there), or update `UTTAPEN_API_KEY` if you use the config file.
- **Model not found:** Copy the exact model ID from `https://api.uttapen.com/v1/models`, including the vendor prefix.
- **Provider not visible:** Click **Show more providers**, or add Uttapen as a custom provider (VSCode) or through `kilo.json` (CLI, Method 2) as described above.

{% callout type="note" %}
This documentation was contributed by the Uttapen team.
{% /callout %}

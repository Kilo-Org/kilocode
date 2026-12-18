---
title: "Using Respan with Kilo Code | LLM Gateway"
description: "Configure Respan in Kilo Code to reach Claude, GPT, Gemini and other models through one OpenAI-compatible gateway with a single API key."
sidebar_label: Respan
---

# Using Respan With Kilo Code

[Respan](https://www.respan.ai) is an LLM gateway. It exposes an OpenAI-compatible API at `https://gateway.respan.ai/v1` and serves models from Anthropic, OpenAI, Google and other labs with one API key.
You can use it from Kilo Code with the built-in Respan provider.

**Website:** [https://www.respan.ai/](https://www.respan.ai/)

## Getting an API Key

1. Sign in to the [Respan platform](https://platform.respan.ai).
2. Open [API keys](https://platform.respan.ai/platform/gateway/api-keys).
3. Create a key and copy it.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon), go to the **Providers** tab, choose **Respan**, and enter your API key.

Then select a Respan model such as `respan/claude-sonnet-5.5` or `respan/gpt-6.2-sol`.

{% /tab %}
{% tab label="CLI" %}

**Method 1 — `/connect` (recommended)**

Run `kilo`, then use the `/connect` command, select **Respan**, and paste your API key when prompted:

```bash
kilo
# then, inside Kilo, run:
/connect
```

**Method 2 — environment variable**

Set the API key as an environment variable:

```bash
export RESPAN_API_KEY="your-api-key"
```

Then set your default model in your `kilo.json` file:

```jsonc
{
  "model": "respan/claude-sonnet-5.5",
}
```

{% /tab %}
{% /tabs %}

## Common Models

- `respan/claude-sonnet-5.5`
- `respan/gpt-6.2-sol`
- `respan/gemini-3.8-flash`

## Tips and Notes

- Respan uses the OpenAI-compatible chat completions API.
- If Respan is not in the provider list yet, run `kilo models --refresh` to update the provider catalog.
- The gateway serves more models than the built-in list. To use another one, add its ID under `provider.respan.models` in `kilo.json` and select it in Kilo Code. The [Respan model list](https://platform.respan.ai/platform/models) has every ID.
- See the [Respan docs](https://www.respan.ai/docs/integrations/gateway/kilo-code) for more on using the gateway with Kilo Code.

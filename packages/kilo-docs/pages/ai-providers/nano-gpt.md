---
title: "Using NanoGPT with Kilo Code"
description: "Configure the built-in NanoGPT provider in Kilo Code with an API key and select NanoGPT models from the VS Code extension or the CLI."
sidebar_label: NanoGPT
---

# Using NanoGPT With Kilo Code

[NanoGPT](https://nano-gpt.com) is a pay-as-you-go API that serves text models from many labs through one OpenAI-compatible endpoint at `https://nano-gpt.com/api/v1`. You can use it from Kilo Code with the built-in NanoGPT provider.

**Website:** [https://nano-gpt.com/](https://nano-gpt.com/)

## Getting an API key

1. Sign in at [nano-gpt.com](https://nano-gpt.com).
2. Open the [API page](https://nano-gpt.com/api).
3. Create a key and copy it.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add NanoGPT and enter your API key.

The extension stores this in your `kilo.json` config file. You can also edit the config file directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

**Method 1 — `/connect` (recommended)**

Run `kilo`, then use the `/connect` command, select **NanoGPT**, and paste your API key when prompted:

```bash
kilo
# then, inside Kilo, run:
/connect
```

**Method 2 — config file**

Set the API key as an environment variable:

```bash
export NANO_GPT_API_KEY="your-api-key"
```

Then configure the built-in NanoGPT provider in your `kilo.json` file (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "nano-gpt": {
      "env": ["NANO_GPT_API_KEY"],
    },
  },
  "model": "nano-gpt/anthropic/claude-sonnet-5.5",
}
```

To list the NanoGPT models Kilo Code knows about, run:

```bash
kilo models nano-gpt
```

{% /tab %}
{% /tabs %}

## Selecting a model

Kilo Code refers to NanoGPT models as `nano-gpt/<model ID>`, for example `nano-gpt/anthropic/claude-sonnet-5.5` or `nano-gpt/deepseek/deepseek-v4.1-flash`. The model ID is the one NanoGPT uses in its own API.

The catalog changes over time. NanoGPT publishes its current model IDs at [`GET /api/v1/models`](https://nano-gpt.com/api/v1/models).

## Tips and notes

- NanoGPT uses the OpenAI-compatible Chat Completions API.
- Tool calling, image input, and reasoning support depend on the model you select. Choose a model with tool calling for agentic work.
- Requests are billed by NanoGPT to the account that owns the API key. See the [NanoGPT documentation](https://docs.nano-gpt.com) for API details.

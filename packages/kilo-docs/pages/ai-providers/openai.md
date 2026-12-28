---
title: "Using OpenAI with Kilo Code | Setup & Models"
description: "Connect the official OpenAI API to Kilo Code. Step-by-step guide to creating an API key and configuring GPT models in VS Code and the CLI."
sidebar_label: OpenAI
---

# Using OpenAI With Kilo Code

Kilo Code supports accessing models directly through the official OpenAI API.

**Website:** [https://openai.com/](https://openai.com/)

{% callout type="tip" %}
**Want to use your ChatGPT subscription instead?** On Kilo's BYOK page, find **Your ChatGPT subscription** and choose **Sign in with ChatGPT**, or sign in to OpenAI directly in VS Code or the CLI. These are separate from the API-key setup below. See [ChatGPT subscription setup](/docs/ai-providers/openai-chatgpt-plus-pro) for supported usage, limits, and billing details.
{% /callout %}

An OpenAI API key uses your OpenAI Platform billing account, not your ChatGPT subscription. Signing in to Kilo with ChatGPT also does not automatically connect your subscription for model usage.

## Getting an API Key

1.  **Sign Up/Sign In:** Go to the [OpenAI Platform](https://platform.openai.com/). Create an account or sign in.
2.  **Navigate to API Keys:** Go to the [API keys](https://platform.openai.com/api-keys) page.
3.  **Create a Key:** Click "Create new secret key". Give your key a descriptive name (e.g., "Kilo Code").
4.  **Copy the Key:** **Important:** Copy the API key _immediately_. You will not be able to see it again. Store it securely.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add OpenAI and enter your API key.

The extension stores your provider credentials in Kilo's `auth.json` credential store, not in `kilo.json`. You can still edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable or configure it in your `kilo.json` config file:

**Environment variable:**

```bash
export OPENAI_API_KEY="your-api-key"
```

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "openai": {
      "env": ["OPENAI_API_KEY"],
    },
  },
}
```

Then set your default model:

```jsonc
{
  "model": "openai/gpt-4.1",
}
```

{% /tab %}
{% /tabs %}

## Tips and Notes

- **ChatGPT/Codex sign-in:** OpenAI limits how much instruction text you can send through the direct ChatGPT/Codex connection. If you see `Invalid 'instructions': string too long`, see [how to reduce instructions from custom agents, rules, and MCP servers](/docs/ai-providers/openai-chatgpt-plus-pro#troubleshooting).
- **Pricing:** Refer to the [OpenAI Pricing](https://openai.com/pricing) page for details on model costs.
- **Azure OpenAI Service:** Use Kilo Code's native `azure` provider for Azure OpenAI, especially GPT-5 deployments. Do not configure Azure GPT-5 through a generic [OpenAI-compatible](/docs/ai-providers/openai-compatible) custom provider.

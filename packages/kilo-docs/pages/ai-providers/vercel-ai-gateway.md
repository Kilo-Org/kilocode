---
title: "Using Vercel AI Gateway with Kilo Code"
description: Configure the Vercel AI Gateway in Kilo Code to robustly access 100+ language models from various providers through a centralized interface.
keywords:
  - kilo code
  - vercel ai gateway
  - ai provider
  - language models
  - api configuration
  - model selection
  - prompt caching
  - usage tracking
  - byok
sidebar_label: Vercel AI Gateway
---

# Using Vercel AI Gateway With Kilo Code

The AI Gateway provides a unified API to access hundreds of models through a single endpoint. It gives you the ability to set budgets, monitor usage, load-balance requests, and manage fallbacks.

Useful links:

- Team dashboard: https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai
- Models catalog: https://vercel.com/ai-gateway/models
- Docs: https://vercel.com/docs/ai-gateway

---

## Getting an API Key

An API key is required for authentication.

1.  **Sign Up/Sign In:** Go to the [Vercel Website](https://vercel.com/) and sign in.
2.  **Get an API Key:** Go to the [API Key page](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys&title=AI+Gateway+API+Key) in the AI Gateway tab. Create a new key.
3.  **Copy the Key:** Copy the API key.

---

## Supported Models

The Vercel AI Gateway supports a large and growing number of models. Kilo Code lists available models from Kilo's `models.dev` catalog, which Kilo ships and refreshes, rather than fetching them live from the gateway's `/v1/models` endpoint. The catalog can include non-language models, so check a model's capabilities and choose a language model for chat and coding tasks.

When you do not select a model, Kilo chooses a default from the provider's available catalog models. Set `model` explicitly if you need a specific model.

Refer to the [Vercel AI Gateway Models page](https://vercel.com/ai-gateway/models) for the complete and up-to-date list.

### Model Capabilities

- **Vision Support**: Many models support image inputs.
- **Tool/Computer Use**: Select models support function calling and computer use.

Check the model description in the dropdown for specific capabilities.

---

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add Vercel AI Gateway and enter your API key.

Credentials you enter in VS Code are handled by the Kilo backend's local credential/auth store and kept in sync with `auth.json`; the extension does not write them to `kilo.json`. You can still edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable or configure it in your `kilo.json` config file:

**Environment variable:**

```bash
export AI_GATEWAY_API_KEY="your-api-key"
```

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "vercel": {
      "env": ["AI_GATEWAY_API_KEY"],
    },
  },
}
```

Then set your default model:

```jsonc
{
  "model": "vercel/anthropic/claude-sonnet-4",
}
```

{% /tab %}
{% /tabs %}

---

## Prompt Caching

Vercel AI Gateway supports automatic prompt caching for select models including Anthropic Claude and OpenAI GPT models. This reduces costs by caching frequently used prompts.

---

## Tips and Notes

- **Model Selection:** The Vercel AI Gateway offers a wide range of models. Experiment to find the best one for your needs.
- **Pricing:** The Vercel AI Gateway charges based on the underlying model's pricing, including costs for cached prompts. See the [Vercel AI Gateway Models page](https://vercel.com/ai-gateway/models) for details.
- **Temperature:** Temperature is sent only for models that support it, using configured or agent settings or model-specific defaults. For other models, Kilo leaves the provider default in place.
- **Bring Your Own Key (BYOK):** The Vercel AI Gateway has **no markup** if you decide to use your own key for the underlying service.
- **More info:** Vercel does not add rate limits. Upstream providers may. New accounts receive $5 credits every 30 days until the first payment.

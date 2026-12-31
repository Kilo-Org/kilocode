---
title: "Using Mistral AI with Kilo Code"
description: "Configure Mistral AI models in Kilo Code. Guide to getting an API key and setup for VS Code and the CLI."
sidebar_label: Mistral AI
---

# Using Mistral AI With Kilo Code

Kilo Code supports accessing models through the Mistral AI API, including Mistral's chat and reasoning models.

**Website:** [https://mistral.ai/](https://mistral.ai/)

## Getting an API Key

1. Sign in to [Mistral AI Studio](https://console.mistral.ai/).
2. Open **API Keys** and create a standard Studio API key.
3. Copy the key and store it securely. Mistral only shows the full key once.

See Mistral's [API key setup guide](https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key) for the current steps.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add Mistral and enter your API key.

The extension stores your provider credentials in Kilo's `auth.json` credential store, not in `kilo.json`. You can still edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable or configure it in your `kilo.json` config file:

**Environment variable:**

```bash
export MISTRAL_API_KEY="your-api-key"
```

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "mistral": {
      "env": ["MISTRAL_API_KEY"],
    },
  },
}
```

Then set your default model:

```jsonc
{
  "model": "mistral/mistral-large-latest",
}
```

{% /tab %}
{% /tabs %}

## Reasoning Variants

Mistral's adjustable reasoning support is exposed for reasoning-capable Mistral Small 4 and Mistral Medium 3.5 models: `mistral-small-2603`, `mistral-small-latest`, `mistral-medium-3.5`, and `mistral-medium-2604`. When one of these models is selected, Kilo offers a `high` variant that sends `reasoningEffort: "high"` to the Mistral provider.

Other Mistral models do not get automatic reasoning variants, even if they appear in the same provider. See Mistral's [reasoning documentation](https://docs.mistral.ai/inference/conversations/reasoning) for provider-level details.

---
title: "Using Fluence with Kilo Code | Unified Inference API"
description: "Configure Fluence in Kilo Code to access frontier and open-weight models through a single OpenAI-compatible API with live model discovery."
sidebar_label: Fluence
---

# Using Fluence With Kilo Code

[Fluence](https://inference.fluence.cloud/docs) provides unified OpenAI-compatible inference across frontier and open-weight models at `https://api.fluence.cloud/v1`. Kilo Code uses the `fluence` provider ID and reads your API key from `FLUENCE_API_KEY`.

**API Keys:** [https://inference.fluence.cloud/app/keys](https://inference.fluence.cloud/app/keys)

**Documentation:** [https://inference.fluence.cloud/docs](https://inference.fluence.cloud/docs)

## Getting an API Key

1. Sign in at [inference.fluence.cloud/app/keys](https://inference.fluence.cloud/app/keys).
2. Create an API key and copy it.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** in the Kilo Code extension.
2. Go to the **Providers** tab, click **Show more providers**, and choose **Fluence**.
3. Enter your Fluence API key.
4. Select a model from the picker.

{% /tab %}
{% tab label="CLI" %}

**Recommended:** connect interactively so the API key is stored in Kilo's `auth.json` store:

1. In the TUI, run `/connect`, choose **Fluence**, and paste your API key.
2. Or from the shell:

```bash
kilo auth login --provider fluence
```

**Environment variable:**

```bash
export FLUENCE_API_KEY="your-api-key"
```

Then select a default model in `kilo.json`:

```jsonc
{
  "model": "fluence/anthropic/claude-sonnet-4.6",
}
```

{% /tab %}
{% /tabs %}

## Live Model Catalog

Kilo Code fetches available models, context limits, output limits, capabilities, and per-token pricing directly from `https://api.fluence.cloud/v1/models`.

To redirect both live model discovery (`/models`) and inference requests to a custom endpoint, set `FLUENCE_BASE_URL`:

```bash
export FLUENCE_BASE_URL="https://api.fluence.cloud/v1"
```

Configuring `provider.fluence.options.baseURL` in `kilo.json` overrides the inference request endpoint only; automatic model discovery ignores project-config `baseURL` to protect credentials and continues using `FLUENCE_BASE_URL` (or `https://api.fluence.cloud/v1`):

```jsonc
{
  "provider": {
    "fluence": {
      "options": {
        "baseURL": "https://api.fluence.cloud/v1",
      },
    },
  },
}
```

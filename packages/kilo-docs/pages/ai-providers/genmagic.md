---
title: "Using GenMagic with Kilo Code"
description: "Connect Kilo Code to GenMagic's pay-as-you-go OpenAI-compatible gateway with one API key."
sidebar_label: GenMagic
---

# Using GenMagic With Kilo Code

[GenMagic](https://genmagic.co) provides a pay-as-you-go OpenAI-compatible API gateway at `https://genmagic.co/api/v1` covering frontier coding and chat LLMs alongside video, image, music, and text-to-speech endpoints from one non-expiring credit balance.

## Before you begin

1. Create an account at [genmagic.co/get-api-key](https://genmagic.co/get-api-key) (verified accounts start with $0.50 in free starter credit, and top-ups start at $5 with no monthly subscription).
2. Generate an API key in your GenMagic settings.
3. Check available model IDs on the [GenMagic model catalog](https://genmagic.co/models) or via `GET https://genmagic.co/api/v1/models`.

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) in Kilo Code and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the OpenAI-compatible configuration:
   - **Provider ID:** `genmagic`
   - **Display Name:** `GenMagic`
   - **Base URL:** `https://genmagic.co/api/v1`
   - **API Key:** Paste your GenMagic API key
4. Add one or more exact model IDs from `GET https://genmagic.co/api/v1/models` and save.

{% /tab %}
{% tab label="CLI" %}

Export your API key and add GenMagic as an OpenAI-compatible custom provider in `~/.config/kilo/kilo.json` or `./kilo.json`:

```bash
export GENMAGIC_API_KEY="your-genmagic-api-key"
```

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "genmagic": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "GenMagic",
      "options": {
        "baseURL": "https://genmagic.co/api/v1",
        "apiKey": "{env:GENMAGIC_API_KEY}"
      },
      "models": {
        "anthropic/claude-sonnet-4.6": {
          "name": "Claude Sonnet 4.6 (via GenMagic)"
        }
      }
    }
  }
}
```

{% /tab %}
{% /tabs %}

## Troubleshooting

- **401 Unauthorized:** Confirm `GENMAGIC_API_KEY` is set and active in [GenMagic settings](https://genmagic.co/app/settings).
- **402 Payment Required:** Check your balance at [genmagic.co/pricing](https://genmagic.co/pricing); failed requests are never charged.
- **Model not found:** Query `https://genmagic.co/api/v1/models` for the exact live `provider/model` ID.

{% callout type="note" %}
This documentation was contributed by the GenMagic team.
{% /callout %}

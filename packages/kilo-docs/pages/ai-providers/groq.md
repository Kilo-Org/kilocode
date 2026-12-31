---
title: "Using Groq with Kilo Code | Fast LLM Inference"
description: "Run Llama and other models at ultra-low latency by configuring Groq in Kilo Code. Setup guide for VS Code and the CLI."
sidebar_label: Groq
---

# Using Groq With Kilo Code

Groq provides ultra-fast inference for various AI models through their high-performance infrastructure. Kilo Code supports accessing models through the Groq API.

**Website:** [https://groq.com/](https://groq.com/)

## Getting an API Key

To use Groq with Kilo Code, you'll need an API key from the [GroqCloud Console](https://console.groq.com/). After signing up or logging in, navigate to the API Keys section of your dashboard to create and copy your key.

## Supported Models

Kilo Code resolves Groq models from the [models.dev](https://models.dev/) catalog. Model availability and capabilities change over time; see the [Groq Documentation](https://console.groq.com/docs/models) for provider-side details.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab to add Groq and enter your API key.

The extension stores your provider credentials in Kilo's `auth.json` credential store, not in `kilo.json`. You can still edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable or configure it in your `kilo.json` config file:

**Environment variable:**

```bash
export GROQ_API_KEY="your-api-key"
```

**Config file** (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "groq": {
      "env": ["GROQ_API_KEY"],
    },
  },
}
```

Then set your default model:

```jsonc
{
  "model": "groq/llama-3.3-70b-versatile",
}
```

{% /tab %}
{% /tabs %}

## Tips and Notes

- **Ultra-Fast Inference:** Groq's hardware acceleration provides exceptionally fast response times
- **Cost-Effective:** Competitive pricing for high-performance inference
- **Rate Limits:** Be aware of API rate limits based on your Groq plan
- **Model Selection:** Choose a model from the catalog based on your use case and required context window.

## Troubleshooting

- **"Invalid API Key":** Verify your API key is correct and active in the Groq Console
- **"Model Not Available":** Check if the selected model is available in your region
- **Rate Limit Errors:** Monitor your usage in the Groq Console and consider upgrading your plan
- **Connection Issues:** Ensure you have a stable internet connection and Groq services are operational

## Pricing

Groq offers competitive pricing based on input and output tokens. Visit the [Groq pricing page](https://groq.com/pricing/) for current rates and plan options.

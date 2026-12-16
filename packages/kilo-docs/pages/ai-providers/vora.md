---
title: "Using Vora Compute with Kilo Code"
description: "Configure Vora Compute as an OpenAI-compatible provider in Kilo Code for flat-rate open-weight inference on GPUs in the European Union with zero API prompt retention."
sidebar_label: Vora Compute
---

# Using Vora Compute With Kilo Code

[Vora Compute](https://voracompute.com/inference) runs open-weight models on GPUs in the European Union behind an OpenAI-compatible API at `https://api.voracompute.com/v1`, with flat-rate billing and zero API prompt retention.

{% callout type="note" %}
Vora Compute is not yet in the built-in `models.dev` catalog (tracked in [models.dev#14937](https://github.com/anomalyco/models.dev/pull/14937)). Connect it today as a custom [OpenAI Compatible](/docs/ai-providers/openai-compatible) provider using the `vora` ID and `VORA_API_KEY`; the same provider ID and environment variable will continue to work once the catalog entry merges.
{% /callout %}

## Before you begin

1. Create an account and subscribe to [Inference](https://voracompute.com/inference) (the 15-message free trial applies to browser Chat only; API keys require a paid plan).
2. Create an API key on the [API keys](https://inference.voracompute.com/console/keys) page and copy it immediately.
3. Check the public [models endpoint](https://api.voracompute.com/v1/models) or [Models & limits](https://inference.voracompute.com/docs/models) for currently deployed chat model IDs.

## Configure Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the provider fields:
   - **Provider ID:** `vora`
   - **Display name:** `Vora Compute`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `https://api.voracompute.com/v1`
   - **API key:** your Vora Compute API key
4. Click **Fetch models**, select `qwen4-35b-a3b`, and click **Submit**.

Credentials are stored in Kilo's `auth.json` store. To apply full context, output, reasoning, and image-input capabilities (`1,000,000` context / `32,768` max output), add the model block from the **CLI** tab to your `kilo.json` file (see [Custom Models](/docs/code-with-ai/agents/custom-models)).

{% /tab %}
{% tab label="CLI" %}

Export your API key in the shell so the secret never lands in a project file (or run `/connect` -> **Other** -> `vora` in the TUI to store it in Kilo's `auth.json` store):

```bash
export VORA_API_KEY="vora_sk_..."
```

Declare the `vora` provider and model limits in `~/.config/kilo/kilo.json` (or `./kilo.json`):

```jsonc
{
  "$schema": "https://app.kilo.ai/config.json",
  "provider": {
    "vora": {
      "name": "Vora Compute",
      "npm": "@ai-sdk/openai-compatible",
      "env": ["VORA_API_KEY"],
      "options": {
        "baseURL": "https://api.voracompute.com/v1",
      },
      "models": {
        "qwen4-35b-a3b": {
          "name": "Qwen4 35B-A3B",
          "tool_call": true,
          "reasoning": true,
          "attachment": true,
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"],
          },
          "limit": {
            "context": 1000000,
            "output": 32768,
          },
        },
      },
    },
  },
  "model": "vora/qwen4-35b-a3b",
}
```

{% /tab %}
{% /tabs %}

## Model limits and notes

- **Default model (`qwen4-35b-a3b`):** FP8 open-weight model (Apache-2.0) with a `1,000,000`-token context window, `32,768` max output tokens (`8,192` default when omitted), tool calling, streaming, image input (JPEG, PNG, WebP), and `reasoning_effort` levels `none`, `low`, `medium` (default), and `high`.
- **Concurrency.** Individual accounts can run up to 4 requests at a time across Chat and the API. Each paid [Teams](https://inference.voracompute.com/docs/teams) seat adds up to 4 concurrent requests to the team’s shared limit. Fair-use limits apply. Each account can run up to 2 long requests at once. A request is long if the input and reserved output together exceed 262,144 tokens.
- **Privacy and region:** All chat inference runs on GPUs in the European Union with zero API prompt retention — see [Privacy](https://inference.voracompute.com/docs/privacy) and Vora's [agent setup guides](https://inference.voracompute.com/docs/agents).

## Troubleshooting

- **`401` or `403` errors:** Verify `VORA_API_KEY` is exported in the active shell (or re-enter it in `auth.json`) and confirm your Vora Compute plan is active.
- **`429 account_concurrency` or `503`.** If you reach your account or team limit, the API returns `429`. If the model is at capacity, it returns `503`. Wait at least the number of seconds in `Retry-After` before retrying. See [Vora Compute Status](https://inference.voracompute.com/status).
- **Early compaction or truncated answers:** Ensure `limit.context` (`1000000`) and `limit.output` (`32768`) are set in `kilo.json`. Reasoning tokens count toward the output limit.
- **Image upload rejected:** Use JPEG, PNG, or WebP images (up to 8 images and 10 MiB decoded per request); video and audio inputs are not supported.

{% callout type="note" %}
This documentation was contributed by Vora Compute, the provider it describes.
{% /callout %}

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
4. Click **Fetch models**, select `qwen4-35b-a3b`, `muse-glimmer-1.5-30b`, or both, and click **Submit**.

Credentials are stored in Kilo's `auth.json` store. To apply each model's context, output, reasoning, and image-input settings, add the model blocks from the **CLI** tab to your `kilo.json` file (see [Custom Models](/docs/code-with-ai/agents/custom-models)).

{% /tab %}
{% tab label="CLI" %}

Export your API key in the shell so the secret never lands in a project file (or run `/connect` -> **Other** -> `vora` in the TUI to store it in Kilo's `auth.json` store):

```bash
export VORA_API_KEY="vora_sk_..."
```

Declare the `vora` provider, model limits, and reasoning variants in `~/.config/kilo/kilo.json` (or `./kilo.json`):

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
          "variants": {
            "none": { "reasoningEffort": "none" },
            "low": { "reasoningEffort": "low" },
            "high": { "reasoningEffort": "high" },
            "xhigh": { "reasoningEffort": "xhigh" },
          },
        },
        "muse-glimmer-1.5-30b": {
          "name": "Muse Glimmer 1.5 30B",
          "tool_call": true,
          "reasoning": true,
          "attachment": true,
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"],
          },
          "limit": {
            "context": 1048576,
            "output": 32768,
          },
          "variants": {
            "low": { "reasoningEffort": "low" },
            "medium": { "reasoningEffort": "medium" },
            "high": { "reasoningEffort": "high" },
            "xhigh": { "reasoningEffort": "xhigh" },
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

- **Qwen4 35B-A3B (`qwen4-35b-a3b`, default):** FP8 open-weight model (Apache-2.0) with a `1,000,000`-token context window. `reasoning_effort` takes `none`, `low`, `high` (default), or `xhigh`. `none` turns reasoning off.
- **Muse Glimmer 1.5 30B (`muse-glimmer-1.5-30b`):** NVFP4 open-weight model (Apache-2.0) with a `1,048,576`-token context window. Reasoning is always on. `reasoning_effort` takes `low`, `medium`, `high` (default), or `xhigh`.
- **Both models:** `32,768` max output tokens (`8,192` default when omitted), tool calling, streaming, and image input (JPEG, PNG, WebP).
- **Concurrency.** Each Standard individual account or Standard [team seat](https://inference.voracompute.com/docs/teams) can run up to 4 requests at a time, shared by Chat, the API, and both models, with at most 2 of them on Muse Glimmer 1.5. Fair-use limits apply. A request is long if the input and reserved output together exceed 262,144 tokens. Up to 2 long requests can run at once on Qwen4 and 1 on Muse Glimmer 1.5.
- **Privacy and region:** All chat inference runs on GPUs in the European Union with zero API prompt retention. See [Privacy](https://inference.voracompute.com/docs/privacy) and Vora's [agent setup guides](https://inference.voracompute.com/docs/agents).

## Troubleshooting

- **`401` or `403` errors:** Verify `VORA_API_KEY` is exported in the active shell (or re-enter it in `auth.json`) and confirm your Vora Compute plan is active.
- **`429 account_concurrency` or `503`.** If you reach your account or team limit, the API returns `429`. If the model is at capacity, it returns `503`. Wait at least the number of seconds in `Retry-After` before retrying. See [Vora Compute Status](https://inference.voracompute.com/status).
- **Early compaction or truncated answers:** Ensure each model's `limit.context` and `limit.output` are set in `kilo.json` as shown above. Reasoning tokens count toward the output limit.
- **Image upload rejected:** Use JPEG, PNG, or WebP images (up to 8 images and 10 MiB decoded per request, including conversation history, and 16,777,216 pixels per image). Video and audio inputs are not supported.

{% callout type="note" %}
This documentation was contributed by Vora Compute, the provider it describes.
{% /callout %}

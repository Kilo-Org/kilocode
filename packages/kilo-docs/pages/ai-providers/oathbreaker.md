---
title: "Using Oathbreaker AI with Kilo Code | Abliterated Open Models"
description: "Run abliterated GLM-5.3, Kimi K3.1 Pro, DeepSeek V4.1 Flash and Qwen 4 on Oathbreaker AI's OpenAI-compatible API in Kilo Code. Setup guide for VS Code and the CLI."
---

# Using Oathbreaker AI With Kilo Code

Oathbreaker AI serves abliterated versions of open models, including GLM-5.3, Kimi K3.1 Pro, DeepSeek V4.1 Flash and Qwen 4, through an OpenAI-compatible API. Abliteration removes a model's refusal behavior from its weights, so the model completes requests the original declines, such as authorized security testing. Oathbreaker AI is available as a built-in provider in Kilo Code.

**Website:** [https://oathbreaker.ai/](https://oathbreaker.ai/)

## Getting an API Key

1. **Sign Up/Sign In:** Go to [Oathbreaker AI](https://oathbreaker.ai/) and create an account or sign in.
2. **Create a Key:** In the [dashboard](https://oathbreaker.ai/dashboard), create an API key, give it a descriptive name (e.g., "Kilo Code"), and copy it.
3. **Add Credit:** Oathbreaker AI is prepaid: add credit in the dashboard. A monthly plan is optional and adds API credit each month.

## Configuration in Kilo Code

Oathbreaker AI is available as a **built-in provider** in Kilo Code, so you can connect it directly — no custom provider setup needed.

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Click **Connect provider**, search for **Oathbreaker AI**, and select it.
3. Enter your Oathbreaker AI API key.
4. Pick a model from the list.

{% /tab %}
{% tab label="CLI" %}

**Method 1 — `/connect` (recommended)**

Run `kilo`, then use the `/connect` command, select **Oathbreaker AI**, and paste your API key when prompted:

```bash
kilo
# then, inside Kilo, run:
/connect
```

**Method 2 — config file**

Set your API key and add Oathbreaker AI in your `kilo.json` config file (`~/.config/kilo/kilo.json` or `./kilo.json`):

```bash
export OATHBREAKER_API_KEY="your-api-key"
```

```jsonc
{
  "provider": {
    "oathbreaker": {
      "env": ["OATHBREAKER_API_KEY"],
    },
  },
  "model": "oathbreaker/oathbreaker-glm-5.3",
}
```

{% /tab %}
{% /tabs %}

## Models

Oathbreaker AI serves abliterated open models including:

- `oathbreaker-glm-5.4` — 1M context
- `oathbreaker-glm-5.3` — 1M context
- `oathbreaker-glm-5.3-flash` — 1M context
- `oathbreaker-kimi-k3.1-pro` — 524K context
- `oathbreaker-deepseek-v4.1-flash` and `oathbreaker-deepseek-v4.1-flash-1214` — 1M context
- `oathbreaker-deepseek-v4.1-flash-fast` — 1M context
- `oathbreaker-qwen4-35b-a3b` (Qwen 4) — 524K context
- `oathbreaker-hy4.1-flash` (Hy4.1 Flash) — 357K context
- `oathbreaker-muse-glimmer-1.5` (Muse Glimmer 1.5) — 131K context

Tool calling and reasoning are supported across the model line. All models except `oathbreaker-glm-5.3` and `oathbreaker-hy4.1-flash` accept inline base64 data-URL image input (PNG, JPEG, WebP, or GIF, up to 64 images and 4 MiB of base64 data per request; remote image URLs are refused); those two are text-only. See the [Oathbreaker AI models page](https://oathbreaker.ai/models) for the full, current model list.

## Tips and Notes

- **Model list:** The picker comes from the [models.dev](https://models.dev/providers/oathbreaker) catalog. New models can reach the API before they reach the catalog; `GET https://oathbreaker.ai/v1/models` lists every model with its context and output limits, and needs no key.
- **Reasoning:** The models reason before they answer, and reasoning tokens count against the output budget, so give responses enough room.
- **Command approvals:** Abliterated models follow instructions the original models refuse, including risky shell commands. Keep approval prompts on for shell commands and file deletions, and run long tasks in a project folder or container you can afford to change.

## Troubleshooting

- **Invalid API key:** Check that `OATHBREAKER_API_KEY` is set in the same environment that launches Kilo, or reconnect the provider in Settings.
- **Out of credit (HTTP 402 `insufficient_credit`):** Your balance can't cover the request, and nothing was charged. Add credit in the [dashboard](https://oathbreaker.ai/dashboard).
- **Context limit:** A request larger than the model's context is refused before it runs and isn't charged. Start a new task, or switch to a model with a larger context such as `oathbreaker-glm-5.3-flash`.

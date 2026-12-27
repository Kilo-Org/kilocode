---
title: "Using Wireseal with Kilo Code"
description: "Configure Wireseal as a custom OpenAI-compatible or Anthropic-compatible AI gateway in Kilo Code with failover routing and optional Ed25519 receipts."
sidebar_label: Wireseal
---

# Using Wireseal With Kilo Code

[Wireseal](https://wireseal.dev/) is an open-source AI gateway ([github.com/arshiaxbt/wireseal](https://github.com/arshiaxbt/wireseal)) that routes across free-tier and BYOK upstream providers behind OpenAI-compatible (`/v1/chat/completions`, `/v1/responses`) and Anthropic-compatible (`/v1/messages`) endpoints, with live `/v1/models` discovery and optional Ed25519 cryptographic receipts.

{% callout type="note" %}
This documentation was contributed by Wireseal's maintainer.
{% /callout %}

You can connect Wireseal to Kilo Code as a custom provider using either the hosted endpoint (`https://api.wireseal.dev/v1`) or a self-hosted instance.

**Website:** [https://wireseal.dev/](https://wireseal.dev/)

## Getting an API Key

1. Sign in at [wireseal.dev/keys](https://wireseal.dev/keys) and connect one or more OAuth or BYOK upstreams.
2. Create a scoped API key (`wsl_live_...`) and copy it.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the custom provider dialog:
   - **Provider ID** — `wireseal`
   - **Display name** — `Wireseal`
   - **Provider API** — Select **OpenAI Compatible** (or **OpenAI Responses** / **Anthropic Messages**).
   - **Base URL** — `https://api.wireseal.dev/v1`
   - **API key** — Paste your Wireseal API key (`wsl_live_...`).
   - **Models** — Select from the auto-fetched `/v1/models` list, or add IDs manually such as `wireseal/never-stop`, `wireseal/auto`, `deepseek/deepseek-v4.1-flash-1214`, or `qwen/qwen4-35b-a3b`.
4. Click **Submit** to save.

{% /tab %}
{% tab label="CLI" %}

Set your Wireseal API key as an environment variable:

```bash
export WIRESEAL_API_KEY="wsl_live_..."
```

Then configure Wireseal as a custom provider in your `kilo.json` file (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "provider": {
    "wireseal": {
      "npm": "@ai-sdk/openai-compatible",
      "env": ["WIRESEAL_API_KEY"],
      "models": {
        "wireseal/never-stop": {
          "name": "Wireseal Never-Stop",
          "limit": {
            "context": 1048576,
            "output": 65536,
          },
        },
        "wireseal/auto": {
          "name": "Wireseal Auto",
          "limit": {
            "context": 1048576,
            "output": 65536,
          },
        },
        "deepseek/deepseek-v4.1-flash-1214": {
          "name": "DeepSeek V4.1 Flash 1214",
          "limit": {
            "context": 1000000,
            "output": 65536,
          },
        },
        "qwen/qwen4-35b-a3b": {
          "name": "Qwen4 35B-A3B",
          "limit": {
            "context": 1048576,
            "output": 65536,
          },
        },
      },
      "options": {
        "baseURL": "https://api.wireseal.dev/v1",
      },
    },
  },
  "model": "wireseal/wireseal/never-stop",
}
```

{% /tab %}
{% /tabs %}

## Routing Modifiers & Models

Wireseal supports composable routing suffixes on any canonical model ID or alias:

- `wireseal/never-stop` — Cross-provider automatic failover on `402`/`429` exhaustion.
- `wireseal/auto` — Automatic routing across healthy free routes.
- `:zdr` — Fail-closed Zero-Data-Retention routing (`HTTP 422` if no ZDR route is available), e.g., `wireseal/auto:zdr`.
- `:redact` — In-RAM reversible secret and PII scrubbing before upstream egress, e.g., `wireseal/never-stop:redact`.

See the live catalog at [https://api.wireseal.dev/v1/models](https://api.wireseal.dev/v1/models) and the [Wireseal developer docs](https://wireseal.dev/developers).

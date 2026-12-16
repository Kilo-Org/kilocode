---
title: "Using HopBase with Kilo Code | Enterprise AI Gateway"
description: "Configure HopBase in Kilo Code to access Claude, GPT, Gemini, DeepSeek, Qwen, GLM, Kimi, and Grok through one key-scoped API gateway."
sidebar_label: HopBase
---

# Using HopBase With Kilo Code

[HopBase](https://hop-base.com) is an enterprise AI gateway that unifies coding, chat, image, video, and speech workloads across Claude, OpenAI GPT / Codex, Google Gemini, DeepSeek, Qwen, GLM, Kimi, and xAI Grok behind a single API key, with high-concurrency routing, automatic failover, and key-scoped spend governance.

**Website:** [https://hop-base.com/](https://hop-base.com/)

## Before You Begin

1. Sign in to the [HopBase Console](https://api.hop-base.com/login).
2. Create an API key and attach the model groups you want that key to access (for example Claude, Codex / GPT, Gemini, DeepSeek, Qwen, or GLM). One key can span multiple non-overlapping groups across model families.
3. Verify the exact model IDs enabled for your key via `GET /v1/models`:

```bash
curl https://api.hop-base.com/v1/models \
  -H "Authorization: Bearer $HOPBASE_API_KEY"
```

{% callout type="note" %}
HopBase scopes model availability to the groups attached to each API key. Calling a model outside your key's groups returns HTTP `404` (`model_not_found`), so always use exact IDs returned by `GET /v1/models`.
{% /callout %}

## Configuration in Kilo Code

HopBase connects to Kilo Code as a **Custom provider** using `https://api.hop-base.com/v1`.

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the custom provider dialog:
   - **Provider ID** — `hopbase` (or `hopbase-claude` for a dedicated Anthropic Messages entry)
   - **Display name** — `HopBase`
   - **Provider API** — Select **OpenAI Compatible** for GPT, Gemini, DeepSeek, Qwen, GLM, Kimi, and Grok models, **OpenAI Responses** for Codex / Responses workflows, or **Anthropic Messages** for Claude models (`https://api.hop-base.com/v1` works across all three because Kilo appends `/chat/completions`, `/responses`, or `/messages` respectively).
   - **Base URL** — `https://api.hop-base.com/v1`
   - **API key** — Paste your HopBase API key.
   - **Models** — Select models from the list auto-detected from `/v1/models`, or enter exact IDs returned for your key.
4. Click **Submit** to save, then pick a HopBase model in the chat model selector.

{% /tab %}
{% tab label="CLI" %}

Export your HopBase API key so secrets stay out of project files:

```bash
export HOPBASE_API_KEY="sk-your-hopbase-key"
```

Declare the custom provider in `~/.config/kilo/kilo.json` (global) or `./kilo.json` (per project). Set `limit` (`context` and `output`) and optional official list `cost` (USD per 1M tokens) so Kilo tracks context windows and estimated token usage accurately:

```jsonc
{
  "provider": {
    "hopbase": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "HopBase",
      "env": ["HOPBASE_API_KEY"],
      "options": {
        "baseURL": "https://api.hop-base.com/v1",
      },
      "models": {
        "deepseek-v4.1-flash-1017": {
          "name": "DeepSeek V4.1 Flash",
          "limit": {
            "context": 1000000,
            "output": 128000,
          },
          "cost": {
            "input": 0.2941,
            "output": 1.176,
            "cache_read": 0.005882,
          },
        },
        "gemini-3.8-flash": {
          "name": "Gemini 3.8 Flash",
          "limit": {
            "context": 1048576,
            "output": 65536,
          },
          "cost": {
            "input": 0.75,
            "output": 3.75,
            "cache_read": 0.075,
          },
        },
      },
    },
  },
  "model": "hopbase/deepseek-v4.1-flash-1017",
}
```

### Native Anthropic Messages for Claude

Claude models preserve extended thinking across tool calls and prompt-caching controls best on the Anthropic Messages protocol (`@ai-sdk/anthropic` appends `/messages` to `baseURL`):

```jsonc
{
  "provider": {
    "hopbase-claude": {
      "npm": "@ai-sdk/anthropic",
      "name": "HopBase (Claude)",
      "env": ["HOPBASE_API_KEY"],
      "options": {
        "baseURL": "https://api.hop-base.com/v1",
      },
      "models": {
        "claude-sonnet-5-5": {
          "name": "Claude Sonnet 5.5",
          "limit": {
            "context": 1000000,
            "output": 128000,
          },
          "cost": {
            "input": 2,
            "output": 10,
            "cache_read": 0.1,
          },
        },
      },
    },
  },
  "model": "hopbase-claude/claude-sonnet-5-5",
}
```

{% /tab %}
{% /tabs %}

## Optional: HopBase MCP Management Server

HopBase also hosts a read-only Streamable HTTP [MCP server](https://hop-base.com/en/docs/getting-started/ai-agent#mcp) at `https://api.hop-base.com/mcp` (published in the Official MCP Registry as `com.hop-base/mcp`). Connecting it in Kilo Code's [MCP configuration](/docs/automate/mcp/using-in-kilo-code) gives the agent read-only tools scoped to your key (`get_balance`, `get_key_info`, `list_models`, `get_usage`, `get_model_limits`, and `search_docs`). Inference traffic always stays on `/v1/*`.

## Cost Tracking and Pricing

Official vendor list-price benchmarks are published at [hop-base.com/pricing](https://hop-base.com/pricing) and in machine-readable JSON at `https://api.hop-base.com/api/v1/models/pricing`. Client-side spend figures in Kilo Code are estimates computed from the `cost` fields you declare; the [HopBase Console](https://api.hop-base.com/login) records authoritative per-request usage and charges.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| HTTP `401` (`missing_api_key` / `invalid_api_key`) | Confirm `HOPBASE_API_KEY` is exported in the shell that launched Kilo, or re-enter the key in the Custom provider dialog. |
| HTTP `404` (`model_not_found`) | Either the key does not include the group serving that model, or the model ID was shortened. Run `GET /v1/models` with the key and copy the exact ID. |
| HTTP `402` (`insufficient_quota`) | Check both your account balance and any per-key spend cap configured on the key in the HopBase Console. |
| HTTP `429` (`user_concurrency_limit` / `apikey_concurrency_limit`) | Concurrent-request cap reached on the account or key; retry with backoff or adjust the key's concurrency limit. |

For additional setup details, see HopBase's [OpenCode & CLI guide](https://hop-base.com/en/docs/tools/opencode) and [IDE setup guide](https://hop-base.com/en/docs/tools/editors).

{% callout type="note" %}
This documentation was contributed by HopBase, the provider it describes.
{% /callout %}

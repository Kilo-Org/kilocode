---
title: "Using FreeAITokens with Kilo Code"
description: "Run Kilo Code on the free tiers of many AI providers through FreeAITokens, an open-source local OpenAI-compatible gateway."
sidebar_label: FreeAITokens
---

# Using FreeAITokens With Kilo Code

[FreeAITokens](https://github.com/timchosen/freeaitokens) is an open-source (MIT) local gateway that puts the free tiers of many AI providers behind one OpenAI-compatible address (default `http://127.0.0.1:4949/v1`), using your own keys plus some providers that need no key. It picks a free model for each request, only among models with tool calling when the request has tools, and moves to another when one runs out.

**Website:** [https://freeaitokens.co](https://freeaitokens.co)  
**Repository:** [https://github.com/timchosen/freeaitokens](https://github.com/timchosen/freeaitokens)

## Prerequisites

1. Add free provider keys (some providers need none):

```bash
npx freeaitokens add
```

2. Start the gateway. The startup banner prints the endpoint and a local token:

```bash
npx freeaitokens
```

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID:** `freeaitokens`
   - **Provider API:** **OpenAI Compatible**
   - **Base URL:** `http://127.0.0.1:4949/v1`
   - **API key:** the token from the startup banner
   - **Models:** `free` (auto-detected)
4. Click **Submit** and pick `freeaitokens/free` in the model picker.

{% /tab %}
{% tab label="CLI" %}

The quickest way is to let FreeAITokens start Kilo for one session, with nothing written to your config:

```bash
npx freeaitokens kilo
```

Or define the provider in your `kilo.json` config file (`~/.config/kilo/kilo.json` or `./kilo.json`):

```jsonc
{
  "model": "freeaitokens/free",
  "provider": {
    "freeaitokens": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "FreeAITokens",
      "options": {
        "baseURL": "http://127.0.0.1:4949/v1",
        "apiKey": "{env:FREEAITOKENS_TOKEN}",
      },
      "models": {
        "free": {
          "name": "Best free model",
          "tool_call": true,
          "limit": { "context": 262144, "output": 32768 },
        },
      },
    },
  },
}
```

Then set `FREEAITOKENS_TOKEN` to the token from the startup banner.

{% /tab %}
{% /tabs %}

## Tips and Notes

- **One model name:** `free` lets the gateway choose. To keep to one provider, use the provider's id as the model (for example `groq`); `npx freeaitokens list` shows them.
- **Keys:** requests go from your machine to each provider, with your own key where the provider needs one (one account per provider).
- **Privacy:** Providers that need no key can be used even after you add keys. Some free tiers may train on prompts and answers (Kilo Gateway, which needs no key, is one), so check the providers' terms before sending anything sensitive.
- **Keep it running:** the gateway must be running while you use Kilo Code.

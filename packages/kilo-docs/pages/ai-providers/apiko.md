---
title: "Using APIKO with Kilo Code"
description: "Connect APIKO to Kilo Code with the built-in apiko provider. Setup guide for the APIKO_API_KEY environment variable and model discovery in VS Code and the CLI."
sidebar_label: APIKO
---

# Using APIKO With Kilo Code

[APIKO](https://apiko.app/) is an AI gateway that serves text models from several families through one API key and one balance. Kilo Code lists it as a built-in provider, so there is no custom provider to declare: the provider ID is `apiko`.

**Website:** [https://apiko.app/](https://apiko.app/)

- **Provider ID:** `apiko`
- **Environment variable:** `APIKO_API_KEY`
- **OpenAI-compatible Base URL:** `https://api.apiko.app/v1`

## Getting an API Key

1. Sign up or sign in at [apiko.app](https://apiko.app/).
2. Open **Dashboard → API Keys** and create a key. The full `sk-...` value is shown once, so copy it straight into an environment variable or a password manager.
3. Make sure the account has a positive balance. A key on an account with no balance cannot call models.

## Configuration in Kilo Code

{% tabs %}
{% tab label="VSCode" %}

Open **Settings** (gear icon) and go to the **Providers** tab. Click **Show more providers**, then search for and select **APIKO** and enter your API key.

The extension stores your provider credentials in Kilo's `auth.json` credential store, not in `kilo.json`. You can still edit your provider configuration directly — see the **CLI** tab for the file format.

{% /tab %}
{% tab label="CLI" %}

Set the API key as an environment variable:

```bash
export APIKO_API_KEY="sk-..."
```

Then list the models your Kilo version ships for this provider. This makes no inference request:

```bash
kilo models apiko
```

At the time of writing that lists `apiko/claude-opus-5-5`, `apiko/claude-sonnet-5-5`, and `apiko/deepseek-v4-pro`. The catalog changes over time, so treat `kilo models apiko` as the source of truth for your version rather than copying model IDs from this page.

Set your default model in `~/.config/kilo/kilo.json` (or `./kilo.json`):

```jsonc
{
  "model": "apiko/claude-sonnet-5-5",
}
```

{% /tab %}
{% /tabs %}

## Model IDs

In Kilo Code a model ID is prefixed with the provider ID, for example `apiko/claude-sonnet-5-5`. When you call the APIKO API directly, the same model is named without the prefix: `claude-sonnet-5-5`. Keep the prefix in Kilo configuration and drop it in direct API calls.

To see every model your key can call, including models Kilo does not list, query the gateway:

```bash
curl https://api.apiko.app/v1/models \
  -H "Authorization: Bearer $APIKO_API_KEY"
```

## Tips and Notes

- **Pricing:** APIKO bills pay as you go from your balance. See the [APIKO model catalog](https://apiko.app/models) for current per-model prices.
- **401 errors:** Check that the key is copied in full, including the `sk-` prefix, and that it has not been revoked in the dashboard.
- **Model not found:** Run `kilo models apiko` and copy an ID exactly as printed, prefix included. A bare ID such as `claude-sonnet-5-5` only works in direct API calls.
- **APIKO documentation:** The [API guide](https://apiko.app/docs/introduction) covers the direct API, key management, and billing.

---
title: "Using Seb AI with Kilo Code"
description: "Connect Seb AI's free chat and coding models to Kilo Code as a custom provider. Setup guide for Seb AI S1, S2 and Coder in VS Code."
sidebar_label: Seb AI
---

# Using Seb AI With Kilo Code

Seb AI is not yet in Kilo Code's built-in provider catalog, so it is added as a **custom provider**. Seb AI's models are trained by Seb AI Inc. It accepts a standard Bearer token (an `X-API-Key` header also works), so it connects like any other OpenAI-compatible provider.

**Website:** [https://sebaioffical.lovable.app](https://sebaioffical.lovable.app)

## Getting an API Key

1.  **Sign Up/Sign In:** Go to [Seb AI](https://sebaioffical.lovable.app) and sign in. (The web chat itself works as a guest; an account is only needed for an API key.)
2.  **Navigate to Settings:** Open **Settings** and find the **API Key Generator**.
3.  **Create a Key:** Generate a key and copy it. Store it securely — treat it like a password.

No credit card is required for the free models (`seb-ai-s1-mini`, `seb-ai-s1`, `seb-ai-s1-pro`, `seb-ai-s2`, `seb-ai-coder`, `seb-ai-s3`).

## Configuration in Kilo Code

1. Open **Settings** (gear icon) and go to the **Providers** tab.
2. Scroll to the bottom and click **Custom provider**.
3. Fill in the dialog:
   - **Provider ID** — `seb-ai`
   - **Display name** — `Seb AI`
   - **Provider API** — **OpenAI Compatible**
   - **Base URL** — `https://sebaioffical.lovable.app/api/sebaiapi`
   - **API key** — paste your Seb AI API key.
   - **Models** — add the model IDs you want, e.g. `seb-ai-coder`, `seb-ai-s1`, `seb-ai-s1-pro`, `seb-ai-s2`, `seb-ai-s1-mini`.
4. Click **Submit**. Seb AI models appear in the model picker.

## Tips and Notes

- **Models:** `seb-ai-s1` (balanced), `seb-ai-s1-pro` (technical), `seb-ai-s2` (rapid, concise), `seb-ai-coder` (code-focused) and `seb-ai-s1-mini` are the free models. `seb-ai-s3` (Advanced), `seb-ai-s4` and `seb-ai-s4-1` are premium/limited. The full live list is at `GET https://sebaioffical.lovable.app/api/sebaiapi/models` (no key needed).
- **Auth:** Paste your key into the API key field (sent as a Bearer token). Seb AI also accepts an `X-API-Key` header.
- **Docs:** [https://sebaioffical.lovable.app/docs](https://sebaioffical.lovable.app/docs)

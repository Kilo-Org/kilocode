---
title: "Using Kilo for Free"
description: "How to use Kilo Code for free — Auto Free, finding free models, and free background tasks"
---

# Using Kilo for Free

Kilo Code supports free models for coding and background tasks.

## Where Kilo Uses Models

1. **Agentic interactions** — Conversations with coding agents in IDE extensions (VS Code, JetBrains), CLI, and cloud services like Code Reviewer
2. **Background tasks** — Automatic session titles and context summarization

To avoid model inference charges, choose free models where available.

## Free Agentic Usage

Kilo provides free models for coding tasks through the Kilo Gateway and partner providers.

### Auto Free

The easiest way to get started is [**Auto Free**](/docs/code-with-ai/agents/auto-model) (`kilo-auto/free`). This is a Kilo-provided model tier that automatically routes your requests to the best available free models — no configuration needed.

{% callout type="warning" title="Data handling for Auto Free" %}
Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services. Do not submit personal or confidential data when using Auto Free. In particular, it may route to NVIDIA's free endpoints.

For NVIDIA free endpoints (Super/Ultra/etc): Trial use only - do not submit personal or confidential data. Your use is logged for security purposes and to improve NVIDIA products and services. The logged session data for improvement purposes is not linked to your identity or any persistent identifier. For more information about our data processing practices, see our [Privacy Policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). By interacting with this endpoint, you consent to our collection, recording, and use of such information and the [NVIDIA API Trial Terms of Service](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf).
{% /callout %}

### Finding Other Free Models

You can also browse and select individual free models. In the model picker, type `free` to filter the list — free models are clearly labeled across all platforms.

**In the IDE Extensions (VS Code, JetBrains):**

1. Click on the current model below the chat window
2. Type `free` in the search box
3. Select any model labeled "(free)"

**In the CLI:**

1. Run `kilo` to open the CLI
2. Use the `/models` command
3. Type `free` to filter the list

{% callout type="note" %}
Some free models may be rate limited by the upstream provider. If you hit a rate limit, try switching to a different free model.
{% /callout %}

### Cloud Tasks

Select a model labeled "(free)" when configuring a cloud task to avoid inference charges. As compute billing rolls out across individual accounts and organization trials in January 2027, those accounts and trials still pay for [cloud compute](https://kilo.ai/pricing#cloud-compute-pricing) when running Cloud Agents or Code Review with a free model. Teams and Enterprise organizations with a paid subscription pay no hourly compute fee for either product.

{% callout type="tip" %}
Available free models change over time as Kilo partners with different inference providers. Subscribe to our blog or join our [Discord](https://kilo.ai/discord) for updates.
{% /callout %}

## Free Background Tasks

Kilo uses a small model in the background for tasks like session titling. By default this is Auto Small, which consumes credits. If the small model is unavailable, Kilo falls back to your primary model — which may also consume credits if it's a paid model.

To avoid credit usage for background tasks, set the small model to a free model:

**In the VS Code extension:** Go to **Settings → Models** and change the small model to any free model.

**In the CLI:** Set the `small_model` parameter in `~/.config/kilo/config.json`:

```json
{
  "small_model": "your-preferred-free-model"
}
```

Replace `your-preferred-free-model` with any free model from the model picker.

## Related Resources

- [Auto Model](/docs/code-with-ai/agents/auto-model) — Smart model routing including the free tier
- [CLI Documentation](/docs/code-with-ai/platforms/cli) — Complete CLI reference

---
title: "Models & Providers"
description: "Learn about the AI models available through the Kilo AI Gateway, including model IDs and how to use them."
---

# Models & Providers

The Kilo AI Gateway provides access to hundreds of AI models through a single unified API. You can switch between models by changing the model ID string -- no code changes required.

## Specifying a model

Models are identified using the format `provider/model-name`. Pass this as the `model` parameter in your request:

```typescript
const result = streamText({
  model: kilo.chat("anthropic/claude-sonnet-4.6"),
  prompt: "Hello!",
})
```

Or in a raw API request:

```json
{
  "model": "anthropic/claude-sonnet-4.6",
  "messages": [{ "role": "user", "content": "Hello!" }]
}
```

## Available models

You can browse the full list of available models via the models endpoint:

```
GET https://ai-gateway.kilo.ai/api/v1/models
```

This returns model information including pricing, context window, and supported features. No authentication is required.

### Popular models

| Model ID | Provider | Description |
|---|---|---|
| `anthropic/claude-opus-4.7` | Anthropic | Most capable Claude model for complex reasoning |
| `anthropic/claude-sonnet-4.6` | Anthropic | Balanced performance and cost |
| `anthropic/claude-haiku-4.5` | Anthropic | Fast and cost-effective |
| `openai/gpt-5.4` | OpenAI | Latest GPT model |
| `openai/gpt-5.4-mini` | OpenAI | Fast and efficient |
| `google/gemini-3.1-pro-preview` | Google | Advanced reasoning |
| `google/gemini-2.5-flash` | Google | Fast and efficient |
| `x-ai/grok-4` | SpaceXAI | Most capable Grok model |
| `x-ai/grok-code-fast-1` | SpaceXAI | Optimized for code tasks |
| `deepseek/deepseek-v3.2` | DeepSeek | Strong coding and reasoning model |
| `moonshotai/kimi-k2.5` | Moonshot | Strong coding and multilingual model |
| `minimax/minimax-m2.7` | MiniMax | High-performance MoE model |

### Free models

Several models are available at no cost, subject to rate limits. Availability changes; check the [live model catalog](https://kilo.ai/models) for current free options and model IDs.

Free models are available to both authenticated and anonymous users. Anonymous users are rate-limited to 200 requests per hour per IP address.

{% callout type="warning" title="NVIDIA free endpoints" %}
For NVIDIA free endpoints (Super/Ultra/etc): Trial use only - do not submit personal or confidential data. Your use is logged for security purposes and to improve NVIDIA products and services. The logged session data for improvement purposes is not linked to your identity or any persistent identifier. For more information about our data processing practices, see our [Privacy Policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). By interacting with this endpoint, you consent to our collection, recording, and use of such information and the [NVIDIA API Trial Terms of Service](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf).
{% /callout %}

### Expensive models

An administrator can flag specific models as expensive in the gateway configuration. A flagged model shows a ` ($$$$)` suffix after its name in the model list, so you can spot higher-cost options before choosing one. The suffix is a label only — pricing and billing are unchanged, and a free model never shows it.

## Auto models

Auto virtual models select an underlying model using tier-specific routing. Frontier uses the `x-kilocode-mode` request header. Efficient classifies task difficulty in session context and falls back to a fixed baseline model, Free uses deterministic affinity across available candidates, and Small uses account balance.

{% callout type="info" title="Underlying models can change" %}
The mappings below reflect the current routing. The underlying models behind each `kilo-auto/*` tier are updated server-side as better options become available or as providers change pricing and availability — the tier IDs themselves remain stable.
{% /callout %}

### `kilo-auto/frontier`

Highest performance and capability for any task. Frontier requests are sent with medium reasoning effort and medium verbosity.

| Mode | Resolved Model |
|---|---|
| `plan`, `general`, `architect`, `orchestrator`, `ask`, `debug` | `anthropic/claude-opus-4.7` |
| `build`, `explore`, `code` | `anthropic/claude-sonnet-4.6` |
| Default (no / unknown mode) | `anthropic/claude-sonnet-4.6` |

### `kilo-auto/efficient`

Session-aware routing that classifies each request by difficulty and routes to the cheapest model proven accurate enough for the task. When no confident routing decision can be made, requests fall back to `z-ai/glm-5.3-flash`.

### `kilo-auto/free`

Free with limited capability. No credits required. The resolved model is selected dynamically per session from a curated set of available free models; the mapping updates server-side as free model availability shifts.

{% callout type="warning" title="Data handling for Auto Free" %}
Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services. Do not submit personal or confidential data when using Auto Free. In particular, it may route to NVIDIA's free endpoints (see NVIDIA Trial Terms of Service above).
{% /callout %}

### `kilo-auto/small`

Automatically routes to a small, fast model for lightweight background tasks (session titles, commit messages, summaries).

| Condition | Resolved Model |
|---|---|
| Account has paid balance | `google/gemma-4-26b-a4b-it` |
| No balance / free account | `google/gemma-4-26b-a4b-it:free` |

### Example usage

```json
{
  "model": "kilo-auto/frontier",
  "messages": [{ "role": "user", "content": "Help me design a database schema" }]
}
```

With the mode header:

```bash
curl -X POST "https://ai-gateway.kilo.ai/api/v1/chat/completions" \
  -H "Authorization: Bearer $KILO_API_KEY" \
  -H "x-kilocode-mode: plan" \
  -H "Content-Type: application/json" \
  -d '{"model": "kilo-auto/efficient", "messages": [{"role": "user", "content": "Design a database schema"}]}'
```

### Resolved model response header

An Auto model picks its underlying model per request, so the concrete model that answers can differ from the tier you requested. When the requested model is a `kilo-auto/*` tier, the response includes a `x-kilo-resolved-model` header naming that model:

```
x-kilo-resolved-model: anthropic/claude-sonnet-4.6
```

The header is set on both streaming and non-streaming responses, so clients that read only headers -- or that drop the body's `model` field -- can still see which model served the request. Requests for a direct (non-Auto) model get no such header.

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

[Free model rate limits](/docs/gateway/usage-and-billing#free-model-rate-limits) apply per account when you're signed in and per IP address when you're anonymous.

{% callout type="warning" title="NVIDIA free endpoints" %}
For NVIDIA free endpoints (Super/Ultra/etc): Trial use only - do not submit personal or confidential data. Your use is logged for security purposes and to improve NVIDIA products and services. The logged session data for improvement purposes is not linked to your identity or any persistent identifier. For more information about our data processing practices, see our [Privacy Policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). By interacting with this endpoint, you consent to our collection, recording, and use of such information and the [NVIDIA API Trial Terms of Service](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf).
{% /callout %}

## Auto models

Auto virtual models select an underlying model using tier-specific routing. Frontier dynamically auto-routes each request using the frontier benchmarked model pool, governed by [Platform routing mode](/docs/code-with-ai/agents/auto-model#platform-routing-mode) and organization model policies. Efficient classifies task difficulty in session context and falls back to a configured rolling-latest alias; `kilo-auto/balanced` is a compatibility alias for Efficient; Free selects from available candidates using weighted random selection with sticky session reuse; Small uses account balance; and Organization Auto routes using your organization's Auto routing configuration.

{% callout type="info" title="Underlying models can change" %}
The mappings below reflect the current routing. The underlying models behind each `kilo-auto/*` tier are updated server-side as better options become available or as providers change pricing and availability — the tier IDs themselves remain stable.
{% /callout %}

### `kilo-auto/frontier`

Highest performance and capability for any task. Frontier dynamically auto-routes each request in session context against the frontier benchmarked model pool, governed by [Platform routing mode](/docs/code-with-ai/agents/auto-model#platform-routing-mode) and organization model policies. There is no static mode lookup table or fixed reasoning or verbosity setting. If no usable routing decision is available, the request falls back to the configured rolling-latest fallback alias (`~openai/gpt-terra-latest`). It returns an `auto_routing_unavailable` error only when that fallback cannot resolve to a concrete model.

### `kilo-auto/efficient`

Session-aware routing that classifies each request by difficulty and routes to the cheapest model proven accurate enough for the task. When no confident routing decision can be made, requests fall back to the configured rolling-latest alias `~deepseek/deepseek-flash-latest`.

### `kilo-auto/balanced`

Compatibility alias for `kilo-auto/efficient`. It uses the same session-aware routing and fallback behavior as Efficient.

### `kilo-auto/free`

Free with limited capability. No credits required. The resolved model is selected per session from a curated set of available free models using weighted random selection, then reused for the session (sticky session reuse) while that model remains eligible. The mapping updates server-side as free model availability shifts.

{% callout type="warning" title="Data handling for Auto Free" %}
Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services. Do not submit personal or confidential data when using Auto Free. In particular, it may route to NVIDIA's free endpoints (see NVIDIA Trial Terms of Service above).
{% /callout %}

### `kilo-auto/small`

Automatically routes to a small, fast model for lightweight background tasks (session titles, commit messages, summaries).

| Condition | Resolved Model |
|---|---|
| Account has paid balance | The gateway tries `google/gemma-4-26b-a4b-it`, `~openai/gpt-luna-latest`, then `~anthropic/claude-haiku-latest` in order and selects the first target allowed by organization model policy and gateway settings. The request is refused if none of these targets are allowed. |
| No balance / free account | `google/gemma-4-26b-a4b-it:free` |

### `kilo-auto/org`

Organization Auto uses your organization's Auto routing configuration and organization model policies. Each mode can optionally define an **Organization Auto Route** to an organization-allowed model or an [organization custom router](/docs/code-with-ai/agents/auto-model#custom-routers) (`kilo-auto/custom/org/<slug>`). When no route is configured for the current mode, Organization Auto uses the Organization Auto fallback instead.

Configure routes in your organization's custom mode settings and review routing settings on the **Auto routing** tab of **Providers & Models** (Enterprise) or the **Auto routing** page (Teams). Only Owners and Admins can edit routes. See [Organization custom modes](/docs/collaborate/teams/custom-modes-org), [Platform routing mode](/docs/code-with-ai/agents/auto-model#platform-routing-mode), and [Model Access Controls](/docs/collaborate/enterprise/model-access-controls#auto-routing-tab) for details.

### Custom routers

Custom routers route across your own model pools. Select a router by its model ID:

| Scope | Model ID |
|---|---|
| Personal | `kilo-auto/custom/<slug>` |
| Organization | `kilo-auto/custom/org/<slug>` |

Organization-scoped model catalogs serve organization custom routers with the `kilo-auto/custom/org/<slug>` form. See [Custom routers](/docs/code-with-ai/agents/auto-model#custom-routers) for configuration details.

### Example usage

```json
{
  "model": "kilo-auto/frontier",
  "messages": [{ "role": "user", "content": "Help me design a database schema" }]
}
```

For efficient auto-routing:

```bash
curl -X POST "https://ai-gateway.kilo.ai/api/v1/chat/completions" \
  -H "Authorization: Bearer $KILO_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "kilo-auto/efficient", "messages": [{"role": "user", "content": "Design a database schema"}]}'
```

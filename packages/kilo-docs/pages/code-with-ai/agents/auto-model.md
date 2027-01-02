---
title: "Auto Model"
description: "Smart model routing that selects an AI model for each Auto Model tier"
---

# Auto Model

Auto Model is a smart routing system that selects an underlying model for you. Each tier uses its own routing strategy so you can balance cost and capability to fit your needs.

| Tier | Best For | Pricing |
|---|---|---|
| `kilo-auto/frontier` | Maximum capability with the best available models | Paid |
| `kilo-auto/efficient` | Lowest cost per task, with capability matched to difficulty | Paid |
| `kilo-auto/free` | The best free models available | Free |

## How It Works

1. Select an Auto Model tier (e.g. `kilo-auto/frontier`) in the model dropdown
2. Work in any mode (Code, Architect, Debug, etc.)
3. Kilo Gateway resolves requests server-side: the Efficient and Frontier tiers route each request using your session context and the tier's benchmarked model pool, while Free selects a free model per session
 
That's it. No configuration needed. Routing happens server-side; the client does not perform a static mode lookup. Efficient and Frontier route per request, while Free selects a model per session.

You can see which underlying models are used, as well as the cost, in the expanded model picker. Model mapping information is also available on the [Gateway Model page](/docs/gateway/models-and-providers#kilo-autofrontier).

{% callout type="info" title="Models can change" %}
The underlying models behind each Auto Model tier are updated server-side as better options become available or as providers change pricing and availability. The tier you select stays the same; the model it routes to may change over time.
{% /callout %}

## Tiers

- **Frontier** — Kilo Gateway dynamically routes each request in session context against the frontier benchmarked model pool, choosing the latest and most capable paid models for reasoning-heavy tasks (planning, architecture, debugging) versus implementation tasks (coding, building, exploring). If no usable routing decision is available, the request falls back to a configured rolling-latest fallback alias.
- **Efficient** — Session-aware routing that classifies the difficulty of each request in real time and routes it to the cheapest model proven accurate enough for that task, based on Kilo's continuously-run benchmarks. Routine work stays lean while harder tasks get a more capable model. Because it watches your session in context, it keeps using a model across related turns and only switches when a cheaper option is clearly worth it. If a routing decision can't be made, it falls back to a configured rolling-latest alias. A good default for most developers who want strong AI assistance without paying frontier prices.
- **Free** — Routes across a curated, server-managed pool of eligible free models from supported providers, selecting the resolved model per session using weighted random selection from available candidates and reusing it for the session (sticky session reuse) while that model remains eligible. If no eligible pool model is available, it falls back to `openrouter/free`. Because free model availability shifts over time as providers change promotional periods, the pool is updated server-side — you always get the best free option without having to track what's currently available. Quality will be lower than paid tiers, and the models may change over time.

### How Auto Efficient routing works

1. Kilo observes your coding session in context
2. It classifies each task by complexity
3. It routes to the benchmark-proven best model for that task automatically

You get lean costs on routine work and stronger models when the work demands it — with no manual switching.

{% callout type="warning" title="Data handling for Auto Free" %}
Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services. Do not submit personal or confidential data when using Auto Free. In particular, it may route to NVIDIA's free endpoints.

For NVIDIA free endpoints (Super/Ultra/etc): Trial use only - do not submit personal or confidential data. Your use is logged for security purposes and to improve NVIDIA products and services. The logged session data for improvement purposes is not linked to your identity or any persistent identifier. For more information about our data processing practices, see our [Privacy Policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). By interacting with this endpoint, you consent to our collection, recording, and use of such information and the [NVIDIA API Trial Terms of Service](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf).
{% /callout %}

## Platform routing mode

**Platform routing mode** controls how Kilo routes requests for the platform Auto Model tiers, `kilo-auto/efficient` and `kilo-auto/frontier`. Configure it on the **Platform routing mode** card in the **Auto routing** tab:

- **Personal** — your [profile page](https://app.kilo.ai/profile)
- **Organization** — on Enterprise plans, your organization's **Providers & Models** page, on the **Auto routing** tab; on Teams plans, your organization's **Auto routing** page. Owners, admins, and billing managers can edit; members see a read-only view.

Choose one of these modes:

| Mode | Routing behavior |
|---|---|
| **Best accuracy per dollar** | Routes each request to the most cost-effective model that meets the required accuracy for the task |
| **Best accuracy** | Routes each request to the most accurate model available, regardless of cost |
| **Cheapest** | Routes each request to the lowest-cost model that meets the required accuracy threshold for the task |

**Best accuracy per dollar** is the default when no personal or organization setting is configured. On your personal profile page, choose **Use default setting** to clear your personal override and inherit the default or your organization's setting. On an organization's Auto routing settings, choose **No organization override** to clear the organization override so members' personal settings or the default apply.

Settings resolve in this order: an organization's setting overrides each member's personal setting, and a personal setting overrides the default. Platform routing mode does not apply to Custom routers, which use their own routing mode.

## Custom routers

**Custom routers** let you define named pools of models and choose your own routing mode for each pool. Select a router by its model ID:

| Scope | Model ID | Where to configure |
|---|---|---|
| Personal | `kilo-auto/custom/<slug>` | Your [profile page](https://app.kilo.ai/profile) |
| Organization | `kilo-auto/custom/org/<slug>` | Your organization's **Auto routing** settings (**Providers & Models** > **Auto routing** on Enterprise plans, or **Auto routing** on Teams plans) |

Each router has these settings:

- **Pool entries** — up to 20 model entries. Each entry is a gateway model or a client provider/model entry. Thinking variants are tracked and evaluated per entry and do not consume separate entry slots.
- **Routing mode** — the router's own routing mode, such as **Best accuracy per dollar** or **Best accuracy**.
- **Benchmark difficulty** — **Efficient** or **Frontier**, which selects the platform benchmark set used to evaluate the router's entries.
- **Default model** — the pool entry used first when a routing decision is null or selects an unservable entry.

Client entries can either link to a platform benchmark with the `measuredAs` field (or `--measured-as` on the CLI) or be evaluated locally with `kilo auto eval`. Evaluation status is tracked per thinking variant. Measurements from an older engine identity keep serving with a stale flag while a fresh evaluation runs; `stale_engine_identity` is an evaluation-upload error rather than a routing failure.

If a routing decision is null or selects an unservable entry, the request falls back to the router's default model and then to other usable pool entries in saved order. It never routes outside the pool, and fails with `custom_router_unavailable` only when no pool entry can serve the request.

For organization routers, owners, admins, and billing managers can edit the router; members see a read-only view. You can also manage client-model entries from the CLI with `kilo auto router list`, `kilo auto router add`, and `kilo auto router remove`, and run missing evaluations with `kilo auto eval`.

## Benefits

### Cost Optimization

Automatically uses the best model for a given task, selecting the best balance of cost and capability for a given task. Uses the more economical models for more straight forward tasks, while reserving stronger reasoning models for planning tasks. You get optimal cost-to-capability ratio without thinking about it.

### No Configuration Required

No need to manually switch models when changing modes. Auto Model handles routing transparently in the background.

### Flexible Cost Control

Pick the tier that fits your budget. Frontier gives you the best models for demanding work; Efficient minimizes cost per task by matching model capability to task difficulty, at a fraction of Frontier's cost; Free costs nothing.

## Getting Started

{% callout type="tip" title="Quick Setup" %}
Select an Auto Model tier from the model dropdown in the Kilo Code chat interface. That's all you need to do.
{% /callout %}

1. Open Kilo Code in VS Code or JetBrains
2. Click the model selector dropdown
3. Choose an Auto Model such as `kilo-auto/frontier` or `kilo-auto/efficient`
4. Start chatting - Kilo Gateway selects the right model automatically

## When to Use Auto Model

Auto Model is ideal for:

- **Developers who frequently switch between planning and coding** - No need to remember which model works best for each task
- **Teams wanting consistent model selection** - Everyone gets optimal routing without individual configuration
- **Cost-conscious developers** - Automatically balances cost and capability
- **New Kilo Code users** - Great defaults without needing to understand model differences

## When to Use a Specific Model

You may want to select a specific model instead when:

- Cost is not a factor for a particular task
- You need a particular model's unique capabilities (e.g., very long context windows)
- You're working with a specialized provider or local model
- You want full control over model selection

## Feedback

{% callout type="note" title="Help Us Improve" %}
Auto Model is actively being improved. We'd love to hear how it's working for you! Share feedback in our [Discord](https://kilo.ai/discord) or [open an issue on GitHub](https://github.com/Kilo-Org/kilocode/issues).
{% /callout %}

## Related

- [Model Selection Guide](/docs/code-with-ai/agents/model-selection) - General guidance on choosing models
- [Using Agents](/docs/code-with-ai/agents/using-agents) - Learn about different Kilo Code agents
- [Using Kilo for Free](/docs/getting-started/using-kilo-for-free) - Cost-effective alternatives

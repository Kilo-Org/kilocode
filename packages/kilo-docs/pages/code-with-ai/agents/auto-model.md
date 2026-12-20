---
title: "Auto Model"
description: "Smart model routing that selects an AI model for each request"
---

# Auto Model

Auto Model is a smart routing system that selects an underlying model for each request. Platform Auto Model tiers route each request server-side in the Kilo Gateway, and custom routers let you define your own model pool and routing mode.

| Tier | Best For | Pricing |
|---|---|---|
| `kilo-auto/frontier` | Maximum capability with the best available models | Paid |
| `kilo-auto/efficient` | Lowest cost per task, with capability matched to difficulty | Paid |
| `kilo-auto/free` | The best free models available | Free |

## How It Works

1. Select an Auto Model tier (e.g. `kilo-auto/frontier`) in the model dropdown
2. Start working in any mode (Code, Architect, Debug, etc.)
3. Kilo Gateway classifies each request in context and routes it to the best model for the selected tier

Platform routing happens server-side per request in the Kilo Gateway. It does not depend on or switch with your client mode, and no configuration is needed.

You can see which underlying models are used, as well as the cost, in the expanded model picker. Model mapping information is also available on the [Gateway Model page](/docs/gateway/models-and-providers#kilo-autofrontier).

{% callout type="info" title="Models can change" %}
The underlying models behind each Auto Model tier are updated server-side as better options become available or as providers change pricing and availability. The tier you select stays the same; the model it routes to may change over time.
{% /callout %}

## Tiers

- **Frontier** — Routes each request server-side in the Kilo Gateway using the frontier benchmarked model pool, governed by [Platform routing mode](#platform-routing-mode) and organization model policies. It uses different models for reasoning-heavy tasks (planning, architecture, debugging) versus implementation tasks (coding, building, exploring), pairing the right capability to each type of work.
- **Efficient** — Session-aware routing that classifies each request by difficulty in real time and routes it to the cheapest model proven accurate enough for that task, based on Kilo's continuously-run benchmarks. Routine work stays lean while harder tasks get a more capable model. Because it watches your session in context, it keeps using a model across related turns and only switches when a cheaper option is clearly worth it. If a confident routing decision can't be made, it falls back to a fixed, cost-effective baseline model, so quality never drops below that baseline. A good default for most developers who want strong AI assistance without paying frontier prices.
- **Free** — Routes each request server-side to the best available free models on OpenRouter, distributing traffic across them. Because free model availability shifts over time as providers change promotional periods, the mapping is updated server-side — you always get the best free option without having to track what's currently available. Quality will be lower than paid tiers, and the models may change over time.

### How Auto Efficient routing works

1. Kilo Gateway observes your coding session in context
2. It classifies each request by difficulty
3. It routes the request server-side to the benchmark-proven best model for that task

You get lean costs on routine work and stronger models when the work demands it — with no manual switching.

{% callout type="warning" title="Data handling for Auto Free" %}
Auto Free may route your requests to providers that log prompts and outputs and use them to improve their services. Do not submit personal or confidential data when using Auto Free. In particular, it may route to NVIDIA's free endpoints.

For NVIDIA free endpoints (Super/Ultra/etc): Trial use only - do not submit personal or confidential data. Your use is logged for security purposes and to improve NVIDIA products and services. The logged session data for improvement purposes is not linked to your identity or any persistent identifier. For more information about our data processing practices, see our [Privacy Policy](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/). By interacting with this endpoint, you consent to our collection, recording, and use of such information and the [NVIDIA API Trial Terms of Service](https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf).
{% /callout %}

## Platform routing mode

**Platform routing mode** controls how the Kilo Gateway routes requests for the platform Auto Model tiers, `kilo-auto/efficient` and `kilo-auto/frontier`. The Gateway applies the selected mode server-side to each request. Configure it on the **Platform routing mode** card in the **Auto routing** tab:

- **Personal** — your [profile page](https://app.kilo.ai/profile)
- **Organization** — your organization's **Providers & Models** page, on the **Auto routing** tab. Owners, admins, and billing managers can edit; members see a read-only view.

Choose one of these modes:

| Mode | Routing behavior |
|---|---|
| **Best accuracy per dollar** | Routes each request to the most cost-effective model that meets the required accuracy for the task |
| **Best accuracy** | Routes each request to the most accurate model available, regardless of cost |
| **Cheapest** | Routes each request to the lowest-cost model available |

Settings resolve in this order: an organization's setting overrides each member's personal setting, and a personal setting overrides the default. Platform routing mode does not apply to Custom routers, which use their own routing mode.

## Custom routers

**Custom routers** let you define named pools of models and choose your own routing mode for each pool. Select a router by its model ID:

| Scope | Model ID | Where to configure |
|---|---|---|
| Personal | `kilo-auto/custom/<slug>` | Your [profile page](https://app.kilo.ai/profile) |
| Organization | `kilo-auto/custom/org/<slug>` | Your organization's **Providers & Models** page |

Each router has these settings:

- **Pool entries** — 1–20 entries. A gateway entry names a gateway model ID. A client entry names a `provider/model` and carries its thinking variants (up to 20). Duplicate entry keys are rejected. Thinking variants are evaluated and selected as exact model-and-variant pairs within the entry; they do not create additional pool entries.
- **Routing mode** — the router's own setting, independent of platform routing mode. Choose **Best accuracy per dollar** or **Best accuracy**.
- **Benchmark difficulty** — **Efficient** or **Frontier**. Selects the benchmark dataset and routing thresholds used for the router's entries. It does not change the router's routing mode or model pool.
- **Default entry** — the pool entry tried first when routing cannot select another entry.

### Benchmarking and routing

Saving a pool starts no benchmark. Routing selects only entries with a usable benchmark measurement.

- Existing or shared platform benchmark measurements can serve multiple pools. An entry can link to a platform measurement (`measuredAs`) using the `--measured-as` flag of `kilo auto router add` or the link control in the web editor.
- Gateway-only entries are benchmarked after an explicit confirmed request.
- Client entries use `kilo auto eval <router>` to run missing evaluations.

### Fallback behavior

When routing cannot select an entry, the router tries the default entry first, then tries the first remaining pool entry the client can serve that fits the request, in saved order. If no pool entry can serve the request, the request fails with the custom router unavailable error. A custom router never routes outside its pool.

For organization routers, owners, admins, and billing managers can edit the router; members see a read-only view. You can also manage client-model entries from the CLI with `kilo auto router list`, `kilo auto router add`, and `kilo auto router remove`, and run missing evaluations with `kilo auto eval`.

## Benefits

### Cost optimization

Automatically uses the best model for a given task, selecting the best balance of cost and capability. It uses more economical models for straightforward tasks while reserving stronger reasoning models for planning tasks. You get an optimal cost-to-capability ratio without thinking about it.

### No configuration required

No need to manually switch models when a task gets harder or easier. Kilo Gateway routes each request transparently in the background.

### Flexible cost control

Pick the tier that fits your budget. Frontier gives you the best models for demanding work; Efficient minimizes cost per task by matching model capability to task difficulty, at a fraction of Frontier's cost; Free costs nothing.

## Getting Started

{% callout type="tip" title="Quick Setup" %}
Select an Auto Model tier from the model dropdown in the Kilo Code chat interface. That's all you need to do.
{% /callout %}

1. Open Kilo Code in VS Code or JetBrains
2. Click the model selector dropdown
3. Choose an Auto Model such as `kilo-auto/frontier` or `kilo-auto/efficient`
4. Start chatting - the Kilo Gateway routes each request to the right model automatically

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

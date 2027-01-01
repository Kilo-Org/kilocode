---
title: "Model Access Controls"
description: "Control which AI models your team can access"
---

# Model Access Controls

{% callout type="info" %}
Blocking models and providers and configuring the **Advanced policies** tab are **Enterprise-only**. Organizations on other plans have unrestricted access to all models and providers. Teams organizations can still configure **Auto routing** and **Custom routers** from their **Auto routing** page.
{% /callout %}

**Model Access Controls** let organization owners and admins block specific AI models or providers for all team members. The system uses a **blocklist** approach: everything is allowed by default, and admins explicitly block what should not be accessible.

By default, newly added models and providers are automatically available to your team without any manual action required. You can change this behavior on the **Advanced policies** tab.

## How It Works

| Scenario | Behavior |
|---|---|
| No blocks configured | All models and providers are available (default) |
| Provider blocked | All current and future models from that provider are unavailable |
| Specific model blocked | Only that model is unavailable; other models from the same provider remain accessible |
| **Enable new models by default** on | New models from enabled providers are enabled automatically |
| **Enable new models by default** off | Newly added models stay disabled until an owner or admin enables them on the **Models** tab; existing enabled models remain enabled |

## Managing Model Access

On Enterprise plans, open **Model Access** in your organization's sidebar. The page title is **Providers & Models**, and the page has four tabs, in order: **Models**, **Providers**, **Auto routing**, and **Advanced policies**.

On Teams plans, open **Auto routing** in your organization's sidebar. It opens only the Auto routing settings, with the **Platform routing mode** and **Custom routers** cards. Teams organizations cannot block models or providers or configure **Advanced policies**.

### Models Tab

Lists all available models across all providers. The table includes these columns:

- **Allowed** — a checkbox to allow or block the model.
- **Model** — the model name and ID, plus requirement icons such as **OpenRouter required** or **BYOK required**.
- **No training** and **ZDR** — privacy protection values.
- **Regions** — inference-region flags such as US, EU, AU, and JP; shown when gateway settings are available.
- **Providers** — the number of providers offering the model.
- **Enabled** — the number of enabled providers offering the model; shown as a dash when the model is disabled, and as a warning at 0 when the model is enabled but no providers are enabled.

For each model you can:

- Toggle access on or off with the **Allowed** checkbox
- Search by model name, ID, or provider slug
- Filter with **Show enabled only**, **No training**, **ZDR**, **Requires**, and **Region**
- Filter with **Requires** to show models by requirement: **All**, **OpenRouter**, **BYOK**, **OpenRouter or BYOK**, or **None** (**OpenRouter** and **OpenRouter or BYOK** appear when gateway settings are available)
- Filter by **Region** to show models available in a specific inference region: **All**, **Available** (**United States**, **European Union**, **Australia**, **Japan**), or **Not available** (**Not in United States**, **Not in European Union**, **Not in Australia**, **Not in Japan**)
- Click **Clear filters** to reset all active filters

The **No training** and **ZDR** values shown for a model cover only its enabled providers and exclude BYOK-only providers and offerings.

### Providers Tab

Lists all providers. The table includes these columns:

- **Allowed** — a checkbox to allow or block the provider.
- **Provider** — the provider name and slug, plus requirement icons such as **OpenRouter required** or **BYOK required**.
- **Headquarters** — the provider's headquarters country.
- **No training** and **ZDR** — privacy protection values.
- **Models** — the number of models the provider offers.
- **Enabled** — the number of enabled models offered by the provider.

For each provider you can:

- Toggle the entire provider on or off with the **Allowed** checkbox (blocks all current and future models from that provider)
- Search by provider name or slug
- Filter with **Show enabled only**, **No training**, **ZDR**, **Requires**, and **Headquarters**
- Filter with **Requires** to show providers by requirement: **All**, **OpenRouter**, **BYOK**, **OpenRouter or BYOK**, or **None** (**OpenRouter** and **OpenRouter or BYOK** appear when gateway settings are available)
- Filter by **Headquarters** using the multi-select list, which defaults to **All**
- Click **Clear filters** to reset all active filters

The **No training** and **ZDR** values shown for a provider cover only that provider's enabled models. When none of a provider's models are enabled, no protection is reported.

When you toggle a provider off, all models it offers become unavailable to team members. Re-enabling the provider restores access to all its models.

### Auto routing tab

The **Auto routing** tab on Enterprise plans—and the **Auto routing** page on Teams plans—contains two cards: **Platform routing mode** and **Custom routers**.

- **Platform routing mode** controls how `kilo-auto/efficient` and `kilo-auto/frontier` are routed.
- **Custom routers** (`kilo-auto/custom/org/<slug>`) hold pools of up to 20 model entries, with thinking variants tracked and evaluated per entry.

Each card saves its own changes independently. Owners, admins, and billing managers can edit these settings; members see a read-only view. See [Platform routing mode](/docs/code-with-ai/agents/auto-model#platform-routing-mode) and [Custom routers](/docs/code-with-ai/agents/auto-model#custom-routers) for how each setting is applied and routed.

### Advanced policies tab

The **Advanced policies** tab contains three cards, in order: **New models**, **Data collection**, and **Request routing**. Owners and admins can edit these settings; members see a read-only view. Changes save immediately when you change them.

#### New models

The **New models** card has an **Enable new models by default** toggle.

- When it is on, new models from enabled providers are enabled automatically.
- When you turn it off, newly added models stay disabled until an owner or admin enables them on the **Models** tab. Each new model is recorded in the audit log, and existing enabled models remain enabled.

#### Data collection

The **Data collection** card sets the organization data collection policy. Choose one of three options:

- **Kilo default** — use Kilo's default data collection behavior.
- **Allow data collection** — allow providers to collect prompts and responses.
- **Deny data collection** — deny data collection for requests.

**Deny data collection** limits requests to providers marked **No training**; providers that may train on prompts are unavailable under this policy. Requests that use your own provider keys (BYOK) are exempt from this policy.

#### Request routing

The **Request routing** card controls where requests are routed and how OpenRouter is used.

- **Inference region** selects where inference requests are routed: **Global**, **United States**, **European Union**, **Australia**, or **Japan**.
- Requests for a model that is unavailable in the selected inference region fail with an error.
- **Allow OpenRouter** controls whether requests can be routed through OpenRouter using Kilo credits. Selecting a specific inference region automatically disables **Allow OpenRouter**.
- To route through OpenRouter with your organization's own OpenRouter key, add that key as a BYOK provider. Requests that use your organization's own provider keys (BYOK) are exempt from these routing rules, including OpenRouter and Vercel AI Gateway keys.
- Kilo Auto and custom routers send prompt prefixes to a classifier through Kilo's OpenRouter connection, or through the Vercel AI Gateway when an inference region is selected, to select a model. The classifier obeys the **Inference region**, **Allow OpenRouter**, model and provider access, and **Data collection** policies. When those policies block the classifier request, routers skip classification and may use a fallback model. Selecting a specific model instead of a router avoids this classifier request.
- Routing through OpenRouter is required for these features:
  - Voice transcription
  - Per-request spending limits
  - Audio inputs (`input_audio`) in Chat Completions and Responses
  - Video inputs (`video_url`) in Chat Completions

### Model and provider details dialogs

Select a model or provider to open its details dialog. The **Regions** column, with inference-region flags such as US, EU, AU, and JP, appears on the **Models** listing table and inside both details dialogs when gateway settings are available; it is not shown on the **Providers** listing table. A listing without region data shows a dash. Listings that require OpenRouter carry an **OpenRouter required** tag.

A provider's details dialog lists that provider's models with an **Enabled** checkbox for each. **Select all** and **Deselect all** above the list allow or deny every model the dialog lists in one action. The change goes into the same unsaved draft as the per-model checkboxes and applies only after you save. The controls are unavailable when you do not have permission to edit.

### Bulk actions

The **Models** and **Providers** tabs share a toolbar that combines **Search**, **Show enabled only**, and bulk actions.

- **Show enabled only** filters the list without changing access.
- **Enable all shown (N)** and **Disable all shown (N)** apply to every entry currently shown, where **N** is the number of entries the action will change. Unavailable entries and entries already in the target state are skipped, and entries you filter out keep their existing state.
- The actions are disabled when there is nothing to change or when you do not have permission to edit.

Bulk actions are useful for onboarding a whole provider at once or blocking a group of models that share a data policy. As with single toggles, save your changes to apply them.

### Saving Changes

A status bar appears at the bottom of the page whenever you have unsaved changes on the **Models** or **Providers** tab. Click **Save** to apply your changes, or **Cancel** to discard them. Changes take effect immediately for all team members once saved.

The **Auto routing** and **Advanced policies** tabs save their changes directly and do not use the bottom status bar.

## Virtual models

Some catalog models do not have a provider of their own. They are still listed on the **Providers & Models** page and follow the same controls as any other model:

- **Latest aliases**, such as `~anthropic/claude-sonnet-latest`, appear under every provider that serves the standard model they point to, and use that provider's pricing and data policy. Access, routing, and data-collection rules treat an alias like its target model.
- **Routers and other provider-less models**, such as `openrouter/auto` or `typesafe/jev-router`, appear under a **Virtual** provider. A router picks a real provider per request, so its price shows as **Varies** instead of a fixed number; free routers are marked as potentially training on data.

Provider controls also decide how a router is routed:

- When your allowed providers include **Virtual**, a router can use the real providers on that same list. If the list has no real provider, the router is denied.
- With no provider allow list configured, routers are unrestricted, like any other model.
- **Virtual** is a Kilo-only slug and is never sent upstream; Kilo routes router requests to a real provider.

## Model pricing

The model and provider detail dialogs show the list price for each model in the **In** and **Out** columns, per million tokens. No struck-through discount is displayed.

When your organization selects an inference region (**United States**, **European Union**, **Australia**, or **Japan**), the dialogs show regional prices and a legend naming the selected region.

- Transcription models show a per-unit rate, such as per hour (`/hour`) or per second (`/second`), with **Out** shown as a dash.
- Some models show **Free** instead of a numeric price.
- Routers and other models with variable pricing show **Varies**.
- Offerings available only through your own provider key show **Billed by provider**.
- When a region costs more than the global list price, a **+N%** surcharge label appears next to its region flag. Hovering over or focusing the label shows a tooltip with that region's **In** and **Out** prices.
- When an offering is unavailable in the selected inference region, **Not available in `<Region>`** appears in place of its price.

## Filtering Options

Use filters to find the models or providers you want to block:

| Filter | Tab | Description |
|---|---|---|
| **Search** | Models & Providers | On **Models**, filter by model name, ID, or provider slug; on **Providers**, filter by provider name or slug |
| **Show enabled only** | Models & Providers | Show only currently allowed items |
| **No training** | Models & Providers | Filter by whether offered models report no training on user prompts (**All**, **Reported**, or **Not guaranteed**) |
| **ZDR** | Models & Providers | Filter by whether offered models report zero data retention (**All**, **Reported**, or **Not guaranteed**) |
| **Requires** | Models & Providers | Filter by requirement (**All**, **OpenRouter**, **BYOK**, **OpenRouter or BYOK**, or **None**); **OpenRouter** and **OpenRouter or BYOK** appear when gateway settings are available |
| **Region** | Models | Filter by supported inference region: **All**, **Available** (**United States**, **European Union**, **Australia**, **Japan**), or **Not available** (**Not in United States**, **Not in European Union**, **Not in Australia**, **Not in Japan**); shown when gateway settings are available |
| **Headquarters** | Providers | Filter by provider headquarters; multi-select defaulting to **All** |
| **Clear filters** | Models & Providers | Reset all active filters when any filter is active |

## Example Use Cases

- **Data compliance**: Block providers that train on prompts or operate outside your required data region.
- **Cost control**: Block high-cost models to prevent accidental expensive usage.
- **Security policy**: Restrict access to a known set of approved providers.

---

## Notes

- On Enterprise plans, **Owners** and **Admins** can modify model access controls on the **Models**, **Providers**, and **Advanced policies** tabs.
- **Owners**, **Admins**, and **Billing Managers** can edit **Auto routing** settings. **Members** have read-only access.
- Individual users cannot override organization-level restrictions.
- Blocking a provider blocks all its models, including models added by that provider in the future.
- Unblocking a provider immediately restores access to all its models.
- To grant models to specific sets of members instead of the whole organization, use [Groups](/docs/collaborate/enterprise/groups). These organization-wide controls remain a hard ceiling that group grants cannot exceed.

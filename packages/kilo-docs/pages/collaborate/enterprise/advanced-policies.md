---
title: "Advanced Policies"
description: "Control how the Kilo Gateway routes requests for your Enterprise organization, including an inference region and OpenRouter availability"
---

# Advanced Policies

{% callout type="info" %}
Advanced policies apply to **Enterprise** organizations. Personal accounts and Teams organizations ignore them.
{% /callout %}

**Advanced policies** control how the Kilo Gateway routes requests for your organization. Open them from **Providers & Models → Advanced policies**. Organization owners and admins can change the policies; members get a read-only view.

## Inference region

Pin gateway inference to a region so organization requests are served from the region you choose. Routing honors the selected region.

## OpenRouter

Turn OpenRouter off to stop the gateway from routing organization requests through OpenRouter. When OpenRouter is off, it no longer serves organization requests through automatic model selection or the organization's model list.

## Availability

- Only organization owners and admins can change advanced policies; members can view them.
- The policies apply to every Enterprise organization. If the organization leaves Enterprise, saved policies stay in storage but stop applying, and the controls are hidden.
- Personal requests and Teams organizations are unaffected.

For model and provider allow and block controls, see [Model Access Controls](/docs/collaborate/enterprise/model-access-controls).

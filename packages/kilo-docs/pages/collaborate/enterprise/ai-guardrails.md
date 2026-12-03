---
title: "AI Guardrails"
description: "Review Enkrypt content-safety scans and understand the limits that apply to them"
---

# AI Guardrails

{% callout type="info" %}
AI Guardrails is an **Enterprise** feature that Kilo enables for your organization.
{% /callout %}

AI Guardrails check your organization's Kilo Gateway requests with Enkrypt, a content-safety service. When Kilo enables guardrails for your organization, the gateway scans both the request and the model's response, and records each scan's outcome along with the detectors that fired.

## Reviewing guardrail scans

Open the organization **Request Logs** and select the **Enkrypt** tab. Each card covers one guardrail scan the request ran, breaking down its Enkrypt calls — how many were needed, allowed, failed, or never sent — and whether its verdicts came from the cache. See [Analytics](/docs/collaborate/teams/analytics#request-logs) for the Request Logs page and its filters.

## Limits

Kilo configures the limits that apply to Enkrypt calls so scans stay within the guardrail service's capacity and do not delay requests indefinitely:

| Setting | Default | Range |
|---|---|---|
| Calls per minute (all gateway instances combined) | 1,000 | 1 – 1,000,000 |
| Guardrail timeout | 60 seconds | 1 – 300 seconds |
| Max characters per scan | 100,000 | 20,000 – 1,000,000 |

- **Calls per minute** is a coarse limit shared by all of Kilo's gateway instances. When the limit is reached, the remaining calls are not made, so the scan proceeds with whatever verdicts it already has.
- **Guardrail timeout** is the shared deadline for one guardrail's Enkrypt calls in a request. It caps how long a blocking scan can hold up the request; when the deadline passes, the scan stops early and its card is marked **Partly failed**.
- **Max characters per scan** caps how much text a single Enkrypt scan sends. Larger inputs are split into scans up to this size.

## Fail-open behavior

When a scan cannot complete — because Enkrypt is unavailable, the deadline passes, or the calls-per-minute limit is reached — it fails open, like an Enkrypt failure: the request continues as if the scan had not run. A call the rate limit refuses is not sent, and the scan report records a `rate_limited` error for it.

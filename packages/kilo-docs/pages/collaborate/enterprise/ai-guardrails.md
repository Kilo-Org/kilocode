---
title: "AI Guardrails"
description: "Scan organization requests for prompt injection and sensitive data"
---

# AI Guardrails

AI Guardrails scan the requests your organization sends to models and can flag or block content before a model responds. Configure them from your organization's **Guardrails** settings on the web or in the [mobile app](/docs/code-with-ai/platforms/mobile#organization-management).

## Input detectors

Kilo provides two input detectors. Each has three modes:

| Detector | What it scans for |
|---|---|
| **Prompt injection** | Instructions that try to override the agent or use it for something other than your request |
| **PII & credentials** | Personal data and secrets in the prompt |

| Mode | Effect |
|---|---|
| **Off** | No scanning |
| **Log only** | Records a match without stopping the request |
| **Block** | Stops the request and returns a message instead of sending it to the model |

### PII and credentials entities

When **PII & credentials** is not off, choose which entities it detects:

| Entity | Matches |
|---|---|
| **PII** | Personal data, such as names, contact details, and other identifying information |
| **Secrets** | Credentials, such as passwords, API keys, and access tokens |

Host names and URLs are not available as entities, because code and tool output name them constantly.

{% callout type="note" %}
Detection is best effort. Start with **Log only** to see what it flags before you turn on **Block**.
{% /callout %}

## Blocking notices

{% callout type="warning" %}
Enkrypt has speed and capacity limits, so blocking scans can delay requests that are large or sent during busy periods.
{% /callout %}

This notice appears whenever any detector is set to **Block**.

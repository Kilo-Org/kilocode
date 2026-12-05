---
title: "Analytics"
description: "Track team usage and performance analytics"
---

# Analytics

Using Kilo seats with an Enterprise or Teams subscription provides detailed usage analytics to help you monitor and understand your organization’s AI usage patterns, costs, and activity through the Kilo Gateway provider.

## Analytics Dashboard Overview

Access your organization’s usage analytics through the **Usage Details** section in your dashboard. The analytics show comprehensive data about your team's usage of the Kilo Gateway provider.

{% callout type="info" title="Usage Scope" %}
This usage overview includes all of your usage of the Kilo Gateway provider. It does **NOT** include any usage made via the Kilo Code extension to other, non-Kilo Code providers. You can choose which API provider to use from the extension's main settings page.

Sign in with ChatGPT requests routed through Kilo are included. Filter **Usage → Provider → `openai-chatgpt`** to isolate those requests and token totals. Cost is **$0** for every Sign in with ChatGPT request.
{% /callout %}

## Analytics API

You can also use the Analytics API to retrieve your organization's usage data programmatically, including costs, requests, and token usage. Organization-wide data is available to Owners, Admins, and Billing Managers. See the [API reference](https://app.kilo.ai/api/docs) for authentication, parameters, and available endpoints.

## Summary Metrics

The dashboard displays five key metrics at the top:

- **Total Spent** - Total cost for the selected time period
- **Total Requests** - Number of API requests made
- **Avg Cost per Request** - Average cost per individual request
- **Total Tokens** - Total tokens processed (input + output)
- **Active Users** - Number of team members who made requests

## Time Period Filters

The dashboard opens on **Past Week** by default. Select from four time period options to view usage data:

- **Past Week** - Last 7 days of usage
- **Past Month** - Last 30 days of usage
- **Past Year** - Last 365 days of usage
- **All** - Complete usage history

## Usage View Options

### Dashboard tabs

Use the view switcher above the dashboard to move between sections. A non-enterprise organization shows **Usage**, **Compute charges**, and **Spend alerts**. An enterprise organization shows **Overview**, **Feature adoption**, **AI usage**, **Compute charges**, and **Spend alerts**. Each tab is deep-linkable through the `?view=` parameter (`compute` and `spend-alerts`).

The **Spend alerts** tab appears only for callers who can manage billing, so members do not get an empty tab. The sidebar keeps only the controls that apply to the current tab: on **Compute charges** it shows Scope and Period, and it is hidden on **Spend alerts**.

### Only My Usage Toggle

Use the **"Only my usage"** toggle to filter the data:

- **Enabled** - Shows only your personal usage data
- **Disabled** - Shows team-wide usage data for all members

### Data Breakdown Views

Choose between two data presentation formats:

### By Day View

Shows usage aggregated by date with columns:

- **DATE** - The specific date
- **COST** - Total spending for that date
- **REQUESTS** - Number of API requests made
- **TOKENS** - Total tokens processed (hover to show input vs. output tokens)
- **USERS** - Number of active users that date

When viewing team data, you can click on any date row to expand and see individual user breakdowns for that day, showing each team member's usage, cost, requests, and tokens.

### By Model & Day View

Shows detailed usage broken down by AI model and date with columns:

- **DATE** - The specific date
- **MODEL** - The AI model used (e.g., anthropic/claude-sonnet-4, openai/gpt-4)
- **COST** - Cost for that model on that date
- **REQUESTS** - Number of requests to that model
- **TOKENS** - Tokens processed by that model (hover to show input vs. output tokens)
- **USERS** - Number of users who used that model

Click on any row to expand and see which specific team members used that model on that date, along with their individual usage statistics.

### By Project View

You can also view usage **by project**.

Project names are automatically parsed from the project's `.git/config` for the remote named `origin` (if there is one).

For example, if the following were in your `.git/config`:

```bash
[remote "origin"]
    url = git@github.com:example-co/example-repo.git
    fetch = +refs/heads/*:refs/remotes/origin/*
```

The project name would be `example-repo`.

You can also manually override the project name in the `.kilo/config.json` file in your project (the legacy `.kilocode/config.json` is still read as a fallback).

To set the project identifier to `my-project`, create a `.kilo/config.json` file with the following contents:

```json
{
  "project": {
    "id": "my-project"
  }
}
```

### Compute usage

Cloud Agent compute usage appears in the **Compute charges** tab, separate from model inference, so you can track container usage and its cost over the selected period. Compute is billed per second while a container is awake; see [Cloud Agent cost](/docs/code-with-ai/platforms/cloud-agent#cost) for the rates. Compute also counts toward [spend alerts](/docs/collaborate/teams/billing#spend-alerts).

## Understanding the Data

### Model Information

The analytics track usage across different AI models, showing the specific model identifiers such as:

- `anthropic/claude-sonnet-4`
- `openai/gpt-5`
- `x-ai/grok-code-fast-1`

The model shown is the one that was requested. Routed models — those the gateway forwards to a different upstream model — show the model that actually served the request instead, matching how the gateway names the model in its responses.

### User Attribution

When viewing team data, you can see:

- Individual team member usage within expanded rows
- Email addresses for user identification
- Per-user cost, request, and token breakdowns

### Cost Tracking

All costs are displayed in USD with detailed precision, helping you:

- Monitor spending patterns over time
- Identify high-usage periods or models
- Track individual team member contributions to costs

## Request Logs

Owners, Admins, and Billing Managers can open **Request Logs** from the organization sidebar to inspect individual Kilo Gateway requests. The **Requests** tab lists the organization's requests from the hour before the selected start time, newest first, showing the time, user, model, provider, cost, input and output tokens, and whether the request used a user's own key (BYOK). Filter by start time, user, or model prefix, and select a request to see how it was routed. When a BYOK request failed over between keys, the routing detail lists every attempt in order, with each attempt's provider, HTTP status, and whether it failed over or served the request.

Request Logs are available to every organization. If your organization has Enkrypt enabled, an **Enkrypt** tab appears next to **Requests**.

## Next Steps

- [Manage team billing settings](/docs/collaborate/teams/billing)
- [Configure team roles and permissions](/docs/collaborate/teams/team-management)

The usage analytics provide the insights needed to optimize your team's AI usage while maintaining visibility into costs and activity patterns.

---
title: "Analytics"
description: "Track team usage and performance analytics"
---

# Analytics

Using Kilo seats with an Enterprise or Teams subscription provides detailed usage analytics to help you monitor and understand your organization’s AI usage patterns, costs, and activity through the Kilo Gateway provider.

## Analytics Dashboard Overview

Access your organization’s usage analytics through the **Usage** page in your dashboard. The analytics show comprehensive data about your team's usage of the Kilo Gateway provider.

{% callout type="info" title="Usage Scope" %}
This usage overview includes all of your usage of the Kilo Gateway provider. It does **NOT** include any usage made via the Kilo Code extension to other, non-Kilo Code providers. You can choose which API provider to use from the extension's main settings page.

Sign in with ChatGPT requests routed through Kilo are included. Filter **Usage → Provider → `openai-chatgpt`** to isolate those requests and token totals. Cost is **$0** for every Sign in with ChatGPT request.
{% /callout %}

## Analytics API

You can also use the Analytics API to retrieve your organization's usage data programmatically, including costs, requests, and token usage. Organization-wide data is available to Owners, Admins, and Billing Managers. See the [API reference](https://app.kilo.ai/api/docs) for authentication, parameters, and available endpoints.

## Usage Tabs

The tabs on the **Usage** page depend on your organization's plan:

- **Enterprise organizations** - See the **Overview**, **Feature adoption**, and **AI usage** tabs.
- **Non-Enterprise organizations** - See a single **Usage** tab.

All organizations also have these additional tabs:

- **Compute charges** - A separate tab for Cloud Agent compute charges, kept distinct from model inference; it is not a section of the detailed usage report.
- **Spend alerts** - A separate tab for configuring and reviewing spending alerts.

## Filters & Controls

The **Filters & Controls** toolbar appears above the report on wide screens and opens as a sidebar drawer on narrow screens. Its controls depend on the report:

- **Scope** - Choose which usage data to view
- **Period** - Choose the time period
- On the detailed usage report, **Accounts**, **Cost Basis**, and **Filters** are also available

## Summary Metrics

The dashboard displays five key metrics at the top:

- **Cost** - Total cost for the selected scope and time period
- **Requests** - Number of API requests made
- **Avg Cost / Req** - Average cost per individual request
- **Tokens** - Total tokens processed (input + output)
- **Active Users** - Number of team members who made requests

## Scope Selector

Use the **Scope** selector to choose which usage data to view:

- **My Usage** - Your own usage only
- **Organization name** - Usage for the organization you are currently viewing, shown by name
- **Child organizations** - Usage for a child organization under the current organization
- **All Organizations** - Combined usage across all organizations; available to parent organizations

In a personal context, the selector shows **Personal**, individual organizations, and **All Usage**.

## Time Period Filters

Select from five time period options to view usage data:

- **Today** - Current day
- **Yesterday** - Previous day
- **Past Week** - Last 7 days of usage
- **Past Month** - Last 30 days of usage
- **Past Year** - Last 365 days of usage

## Data Breakdown Views

- **Trends** chart - Usage over time for the selected scope and period
- **Breakdown charts** - Usage split by **Features**, **Models**, **Projects**, and, for organization-wide scopes, **Users**
- **Detailed Breakdown** table - Itemized usage rows that you can filter, group, and change granularity; select **Download CSV** to download the table
- **By Project** - Usage grouped by project, with project names parsed from the `origin` remote in `.git/config` or set in `.kilo/config.json`

### By Project View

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

Cloud Agent compute usage appears in the separate **Compute charges** tab, kept distinct from model inference, so you can track container usage and its cost over the selected period. Compute is billed per second while a container is awake; see [Cloud Agent cost](/docs/code-with-ai/platforms/cloud-agent#cost) for the rates. Compute also counts toward [spend alerts](/docs/collaborate/teams/billing#spend-alerts).

## Role Access

Owners and Billing Managers can view organization-wide usage, including child organizations and **All Organizations** for parent organizations. Admins and Members only see their own usage. Organization-wide Analytics API access and **Request Logs** are restricted to Owners, Admins, and Billing Managers.

## Understanding the Data

### Model Information

The analytics track usage across different AI models, showing the specific model identifiers such as:

- `anthropic/claude-sonnet-4`
- `openai/gpt-5`
- `x-ai/grok-code-fast-1`

### User Attribution

When viewing team data, you can see:

- Individual team member usage in the **Users** breakdown and the detailed usage table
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

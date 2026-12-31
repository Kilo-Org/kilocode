---
title: "Dashboard"
description: "Manage your team from the Kilo Code dashboard"
---

# Dashboard

The Kilo seats dashboard is the first screen that comes up when you visit [the Kilo Code web app](https://app.kilo.ai). It provides complete visibility into your team's AI usage, costs, and management.

{% image src="/docs/img/teams/dashboard.png" alt="Invite your team members" width="700" /%}

## Dashboard navigation

The organization sidebar groups navigation into **Dashboard**, **Cloud**, and **Account** sections, plus a **KiloClaw** section that appears only when KiloClaw is available to your organization. Pages that require a specific plan or role appear only when your organization and role qualify, and individual actions within a page can have tighter restrictions.

### Dashboard section

- **Welcome** (organizations created within the last week) - Getting started tasks for new organizations.
- **Organization** - Your organization overview, team management, and organization settings cards, including SSO. See [Team management](/docs/collaborate/teams/team-management) and [Single Sign-On (SSO)](/docs/collaborate/enterprise/sso).
- **Usage** - Usage analytics and cost tracking. See [Analytics](/docs/collaborate/teams/analytics).
- **Request Logs** (Owners, Admins, and Billing Managers) - Inspect individual Kilo Gateway requests. See [Analytics](/docs/collaborate/teams/analytics#request-logs).
- **Sub-organizations** (Owners, Admins, and Billing Managers; parent organizations with sub-organizations) - Manage people, usage, credits, models, and permissions across business units. See [Manage sub-organizations](/docs/collaborate/enterprise/sub-organizations).

### Cloud section

- **Cloud Agent** - Start and manage organization Cloud Agent sessions. See [Cloud Agent](/docs/code-with-ai/platforms/cloud-agent).
- **Sessions** - Browse organization Cloud Agent sessions.
- **Webhooks / Triggers** - Configure webhook and scheduled triggers for organization sessions.
- **Code Reviewer** - Configure automated code reviews for the organization. See [Code Reviews](/docs/automate/code-reviews/overview).
- **Security Agent** - Review dependency vulnerability findings for the organization. See [Security Agent](/docs/deploy-secure/security-reviews).

### Account section

- **Groups / Policies** (Enterprise only) - Organize members into groups and attach policies such as model access. See [Groups](/docs/collaborate/enterprise/groups).
- **Subscriptions** (Owners, Admins, and Billing Managers) - Manage your plan and seat allocation. See [Subscriptions and seats](#subscriptions-and-seats).
- **Integrations** - Connect GitHub, GitLab, Bitbucket Cloud, Slack, Linear, and DoltHub for organization workflows, plus existing Discord connections. See [Integrations](/docs/automate/integrations).
- **Service Accounts** (Owners and Admins) - Create dedicated accounts for background inference, shared integrations, and CI/CD pipelines. See [Service Accounts](/docs/collaborate/teams/service-accounts).
- **Model Access** (Enterprise only; Owners and Admins can edit the **Models**, **Providers**, and **Advanced policies** tabs; Owners, Admins, and Billing Managers can edit **Auto routing**; Billing Managers have read-only access to the **Models**, **Providers**, and **Advanced policies** tabs, and Members have read-only access throughout) - Control which models and providers your team can use. See [Model Access Controls](/docs/collaborate/enterprise/model-access-controls).
- **Auto routing** (Teams only; Owners, Admins, and Billing Managers can edit; Members have read-only access) - Configure **Platform routing mode** and **Custom routers** for your organization. See [Model Access Controls](/docs/collaborate/enterprise/model-access-controls#auto-routing-tab).
- **Custom Modes** - Share organization-specific modes with your team. See [Custom Modes for Organizations](/docs/collaborate/teams/custom-modes-org).
- **Audit Logs** (Enterprise only; Owners) - Review timestamped organization activity. See [Audit Logs](/docs/collaborate/enterprise/audit-logs).
- **Invoices** (Owners, Admins, and Billing Managers) - View and download billing history and invoices. See [Billing](/docs/collaborate/teams/billing).
- **Bring Your Own Key (BYOK)** - Store shared provider API keys for your team; pasted organization keys are managed by Owners and Admins. See [Bring Your Own Key (BYOK)](/docs/getting-started/byok).

### KiloClaw section

The **KiloClaw** section appears only when your organization has an active KiloClaw subscription and instance. It opens a submenu with **Chat**, **Settings**, and **What's New**, plus **Agents** for Kilo admins.

## Organization overview

The **Organization** page is your central hub for team management and organization settings. The overview cards shown to you depend on your organization's plan and your role.

### Organization overview cards

- **Organization Information** (Owners, Admins, and Billing Managers) - Shows the organization name and company domain, current credit balance, auto top-up status, and expiring credits. Use **Buy More Credits** to purchase credits, **View Payments** to review payments, and configure low-balance alerts for the organization from this card. See [Billing](/docs/collaborate/teams/billing).
- **Members** - Lists active members and pending invitations. **Invite Member** appears for Owners, Admins, and Billing Managers; Billing Managers can invite Members only. See [Team management](/docs/collaborate/teams/team-management).
- **Seat Usage** - Shows seats used and your plan's seat allocation. Select **Manage Subscription** to change seats or billing. See [Subscriptions and seats](#subscriptions-and-seats).
- **Sub-organizations** (Owners, Admins, and Billing Managers) - Select **Manage sub-organizations** to manage people, usage, credits, models, and permissions across business units, or **Set up sub-organizations** to create one. See [Manage sub-organizations](/docs/collaborate/enterprise/sub-organizations).
- **Data Collection Policy** (Teams only) - Use the **Data Collection Policy** selector to choose **Kilo default**, **Allow data collection**, or **Deny data collection**. Owners and Admins can edit; other roles have read-only access. See [Data collection controls](/docs/gateway/usage-and-billing#data-collection-controls).
- **Providers and models** (Enterprise only) - Review provider and model access. Owners and Admins can edit; Members and Billing Managers have read-only access. See [Model Access Controls](/docs/collaborate/enterprise/model-access-controls).
- **AI Guardrails** (Owners and Admins; appears when AI guardrails are enabled for the organization) - Select **Configure guardrails** to view and edit AI guardrail settings.
- **Browser control** - Choose **Allow**, **Bundled browser only**, or **Off**. Allowed origins are saved separately. Only Owners and Admins can edit these settings.
- **Local session sync** (Owners and Admins; appears when available) - View and edit whether local v2 session history syncs to Kilo Cloud. See [Where your session data lives](/docs/collaborate/sessions-sharing#where-your-session-data-lives).
- **Kilo Pass Usage** (Owners, Admins, and Billing Managers) - Shows the organization's Kilo Pass usage. Select **Manage Subscription** to manage the Kilo Pass plan. See [Kilo Pass for Organizations](/docs/collaborate/teams/billing#kilo-pass-for-organizations).
- **Active KiloClaws** (Owners, Admins, and Billing Managers) - Shows the organization's active KiloClaw instances.
- **Single Sign-On** (Enterprise only) - Select **Set up SSO** to configure Single Sign-On for your organization; only Owners can set up SSO. See [SSO](/docs/collaborate/enterprise/sso).
- **Email preferences** (Owners and Admins) - Configure low-balance alert email preferences for the organization.
- **Support** - Get help with your organization and contact Kilo support.

## Usage and analytics

Visibility into your team's AI consumption and costs through the **Usage** page. See [Analytics](/docs/collaborate/teams/analytics) for full details.

### Usage tabs

The tabs on the **Usage** page depend on your organization's plan:

- **Enterprise organizations** - See the **Overview**, **Feature adoption**, and **AI usage** tabs.
- **Non-Enterprise organizations** - See a single **Usage** tab.

All organizations also have these additional tabs:

- **Compute charges** - A separate tab for Cloud Agent compute charges, kept distinct from model inference; it is not a section of the detailed usage report.
- **Spend alerts** - A separate tab for configuring and reviewing spending alerts.

### Filters & Controls

The **Filters & Controls** toolbar appears above the report on wide screens and opens as a sidebar drawer on narrow screens. Its controls depend on the report:

- **Scope** - Choose which usage data to view
- **Period** - Choose the time period
- On the detailed usage report, **Accounts**, **Cost Basis**, and **Filters** are also available

### Scope selector

Use the **Scope** selector to choose which usage data to view:

- **My Usage** - Your own usage only
- **Organization name** - Usage for the organization you are currently viewing, shown by name
- **Child organizations** - Usage for a child organization under the current organization
- **All Organizations** - Combined usage across all organizations; available to parent organizations

In a personal context, the selector shows **Personal**, individual organizations, and **All Usage**.

### Time period filters

Select from five **Period** options:

- **Today** - Usage for the current day
- **Yesterday** - Usage for the previous day
- **Past Week** - Last 7 days of usage
- **Past Month** - Last 30 days of usage
- **Past Year** - Last 365 days of usage

### Detailed usage report

- **Summary cards** - **Cost**, **Requests**, **Avg Cost / Req**, **Tokens**, and **Active Users** (only for organization-wide views) reflect the selected scope and time period
- **Trends** chart - Usage over time for the selected scope and period
- **Breakdown charts** - Usage split by **Features**, **Models**, **Projects**, and, for organization-wide scopes, **Users**
- **Detailed Breakdown** table - Itemized usage rows that you can filter, group, and change granularity; select **Download CSV** to download the table
- **By Project** - Usage grouped by project, with project names parsed from the `origin` remote in `.git/config` or set in `.kilo/config.json`

### Role access

Owners and Billing Managers can view organization-wide usage, including child organizations and **All Organizations** for parent organizations. Admins and Members only see their own usage. Organization-wide Analytics API access and **Request Logs** are restricted to Owners, Admins, and Billing Managers.

## Billing and invoices

Complete financial management for your Kilo Teams subscription.

- **Available credits** remaining
- **Downloadable invoices** for expense reporting
- **Payment status** for each billing cycle
- **Primary payment method** on file
- **Payment history** with transaction details

### Purchase history

- **Credit purchases** with timestamps
- **Subscription changes** (seat additions/removals)
- **Refunds and adjustments** (if any)
- **Promotional credits** applied

## Subscriptions and seats

Manage your Kilo Teams plan and seat allocation.

### Current plan details

- **Plan type** (Kilo Teams)
- **Cost** per seat ($15/user/month billed annually, or $18/user/month billed monthly)
- **Billing cycle** dates and next charge
- **Plan benefits** and included features

### Seat management

- **Current seat count** and utilization
- **Available seats** for new team members
- **Seat history** showing additions and removals
- **Cost impact** of seat changes with pro-rating

### Quick actions

- **Add seats** for team growth
- **Remove unused seats** to optimize costs
- **Change billing frequency** (if available)
- **Cancel subscription** (with confirmation)

### Billing cycle information

- **Next billing date** and amount
- **Pro-rating calculations** for mid-cycle changes
- **Renewal settings** and automatic billing
- **Cancellation policy** and effective dates

## Model Access (Enterprise only)

- Enable or disable models and providers
- Filter the **Models** and **Providers** tabs with **Search** and **Show enabled only**
- Filter the **Providers** tab further by **No training**, **ZDR**, **Requires**, and **Headquarters**
- Enable or disable all shown models or providers with the bulk actions

### Model and provider details

In a model's or provider's details dialog, the listing table includes a **Regions** column with inference-region flags such as US, EU, AU, and JP. A listing without region data shows a dash. Listings that require OpenRouter carry an **OpenRouter required** tag.

Model Access is Enterprise-only; organizations on other plans cannot open the **Providers & Models** page. Teams organizations can configure **Platform routing mode** and **Custom routers** from their **Auto routing** page. See [Model Access Controls](/docs/collaborate/enterprise/model-access-controls).

## Single Sign-On (SSO) (Enterprise only)

- Set up SSO if not already configured. See [SSO](/docs/collaborate/enterprise/sso).

## Audit Logs (Enterprise only)

- View timestamped user activities across the organization
- View total events within dated periods
- Filter by action time, user, and date

## Next steps

- [Learn about team management](/docs/collaborate/teams/team-management)
- [Understand billing and credits](/docs/collaborate/teams/billing)
- [Explore usage analytics](/docs/collaborate/teams/analytics)

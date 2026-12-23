---
title: "Bitbucket Cloud Code Reviews"
description: "Set up automated AI code reviews on Bitbucket Cloud pull requests"
---

# Bitbucket Cloud Code Reviews

Kilo's Code Reviews integrate with **Bitbucket Cloud** to automatically review pull requests with AI. When a pull request is opened, updated, or reopened, the Review Agent analyzes the changes and posts a summary comment and inline comments directly on the pull request.

Bitbucket Cloud Code Reviews are available for **organization accounts only**. Personal accounts cannot connect Bitbucket Cloud or enable Code Reviews for Bitbucket repositories.

## Prerequisites

- A Kilo organization account at [app.kilo.ai](https://app.kilo.ai)
- Permission to manage your organization's Bitbucket integration
- A **Bitbucket Premium** workspace
- A Bitbucket Cloud **Workspace Access Token** with access to the repositories you want to review and the following permissions: **Account Read**, **Repository Read**, **Repository Write**, **Pull request Read**, **Webhooks Read**, and **Webhooks Write**. Create the token in your Bitbucket workspace settings under **Access tokens**. A Workspace Access Token connection is required for Code Reviews.
- Kilo Code credits for AI model usage

## Connection methods

Kilo supports two Bitbucket Cloud connection methods for organizations:

| Method | Use for | Code Reviews |
|---|---|---|
| Workspace Access Token (recommended) | Repository access and automated code reviews | Supported (required) |
| OAuth | Organization repository access when a Workspace Access Token is not available | Not supported |

A Bitbucket workspace accepts one Kilo connection. Connecting a workspace again replaces the stored connection.

### Workspace Access Token

This is the recommended method and the only connection method that can enable Bitbucket Cloud Code Reviews. Create the token in your Bitbucket workspace settings under **Access tokens** with the permissions listed in [Prerequisites](#prerequisites).

### OAuth

Use OAuth for organization repository access when a Workspace Access Token is not available. An OAuth connection cannot enable Bitbucket Cloud Code Reviews.

- Authorize with a dedicated Bitbucket **service bot account**, not a personal account. The connection is shared with everyone in the organization.
- If the authorizing account has access to multiple workspaces, choose the workspace to connect after authorization.
- Disconnecting the connection in Kilo removes the stored credential and repository cache, but does not revoke OAuth access in Bitbucket. Revoke access from the service bot account in Bitbucket if you want to remove it there too.

To use Code Reviews with a workspace that is connected through OAuth, reconnect the workspace with a Workspace Access Token in your organization's [Integrations](https://app.kilo.ai/integrations) page.

## Setup

### Step 1: Connect Bitbucket Cloud

1. Open your organization's [Integrations](https://app.kilo.ai/integrations) page.
2. Select the Bitbucket Cloud integration and choose a connection method:
   - **Workspace Access Token** (recommended, required for Code Reviews): paste the token and save.
   - **OAuth**: authorize with a dedicated Bitbucket service bot account, then select a workspace if multiple workspaces are available.
3. Save the connection. A Bitbucket workspace accepts one Kilo connection; connecting again replaces the stored connection.

Once connected with a Workspace Access Token, return here to configure the Review Agent.

### Step 2: Configure the Review Agent

1. Go to your organization → **Code Reviews**.
2. Toggle **Enable AI Code Review** to on.
3. Configure your preferences:
   - **AI Model** — Select from available models (default: Claude Sonnet 4.5)
   - **Review Style** — Strict, Balanced, or Lenient
   - **Repository Selection** — All repositories or select specific ones
   - **Focus Areas** — Security, performance, bugs, style, testing, documentation
4. Click **Save Configuration**.

{% callout type="note" %}
`REVIEW.md` is not currently supported for Bitbucket Cloud repositories.
{% /callout %}

When you select repositories, Kilo **automatically manages webhooks** on the workspace.

### Step 3: Open a Pull Request

Once configured, the Review Agent automatically runs when:

| PR Event | Triggers Review |
|---|---|
| PR opened | ✅ Yes |
| New commits pushed to PR | ✅ Yes |
| PR reopened | ✅ Yes |
| Draft PR opened or updated | ❌ Skipped |
| PR closed | ❌ No |
| PR merged | ❌ No |

## What to Expect

When a review triggers:

1. The AI model analyzes the diff and changed files.
2. The agent posts:
   - A **summary comment** on the pull request with overall findings
   - **Inline comments** on specific lines with issues and suggestions
   - Severity tags (critical, warning, info)

### When You Push New Commits

- The previous review is **automatically cancelled** (no stale feedback)
- A new review starts for the latest commit
- If a previous summary comment exists, it is **updated in place**

## Manual Pull Request URL Trigger

A Kilo administrator can start a review for a specific pull request without waiting for a webhook event:

1. Open your organization's **Code Reviews** page.
2. Paste the Bitbucket Cloud pull request URL into the manual pull request URL field.
3. Start the review.

This control is only available to Kilo administrators. Use it when you enable Code Reviews for existing pull requests, after reconnecting Bitbucket Cloud, or when you want to retry a review whose webhook delivery failed.

## Webhooks

Kilo manages Bitbucket Cloud webhooks automatically:

- **Created** when you select repositories for Code Reviews
- **Updated** when your repository selection changes
- **Removed** when you disable reviews or remove the repositories

You don't need to set up webhooks manually.

## Troubleshooting

### Reviews are not triggering

1. Verify your organization's Bitbucket Cloud integration is connected with a valid Workspace Access Token (an OAuth connection cannot enable Code Reviews)
2. Check that the Review Agent is **enabled** for your organization
3. Ensure the repository is in the selected repository list
4. Confirm the pull request is not a draft
5. Confirm you are using a Bitbucket Cloud pull request URL in the manual trigger

### Bitbucket Cloud Code Reviews are not available after connecting with OAuth

OAuth connections provide organization repository access only and cannot enable Bitbucket Cloud Code Reviews. To use Code Reviews, switch the workspace to a Workspace Access Token connection:

1. Open your organization's [Integrations](https://app.kilo.ai/integrations) page.
2. Reconnect the Bitbucket Cloud integration using a **Workspace Access Token** with the required permissions.
3. Return to your organization's **Code Reviews** page and enable AI Code Review.

### The workspace access token is rejected

- Verify the token belongs to the Bitbucket workspace you connected and was created in that workspace's settings under **Access tokens**
- Confirm the token grants access to the selected repositories and has the required permissions (**Account Read**, **Repository Read**, **Repository Write**, **Pull request Read**, **Webhooks Read**, and **Webhooks Write**) — without **Webhooks Write**, Kilo cannot create webhooks and reviews won't trigger automatically
- If the token was revoked or rotated in Bitbucket, reconnect the workspace with a new Workspace Access Token

### Reviews are failing

- Check the Code Reviews page for error details
- Ensure you have sufficient Kilo Code credits
- Very large pull requests may time out — consider splitting the change into smaller pull requests

### Bitbucket is not offered for a personal account

Bitbucket Cloud Code Reviews require an organization. Switch to your organization context in the Kilo dashboard, or contact an organization owner to connect Bitbucket.

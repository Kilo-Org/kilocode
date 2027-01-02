---
title: "Integrations"
description: "Overview of Kilo Code integrations"
---

# Kilo Code Integrations

Kilo Integrations lets you connect GitHub, GitLab, and Bitbucket Cloud for repository workflows, Slack and Linear for chat and issue workflows, and DoltHub for Dolt-versioned data. Existing Discord connections remain visible, but Discord is not available for new installations. Once connected, Kilo can access authorized resources securely, enabling features like **Code Reviews**, **Cloud Agents**, **Kilo Deploy**, and data workflows through **Kilo Connect**.

## Supported Platforms

| Platform | Integration Type | Details |
|---|---|---|
| GitHub | GitHub App | [GitHub Setup](#connecting-github) |
| GitLab | OAuth or PAT | [GitLab Setup](#connecting-gitlab) |
| Bitbucket Cloud | Workspace Access Token or OAuth | [Bitbucket Setup](#bitbucket) |
| Slack | Slack OAuth | [Slack Setup](/docs/code-with-ai/platforms/slack#setup) |
| Linear | Linear OAuth | [Linear Setup](/docs/code-with-ai/platforms/linear#setup) |
| DoltHub | OAuth | [DoltHub Setup](#connecting-dolthub) |
| Discord | Existing connections only | Not available for new installations; existing connections remain visible |

## What You Can Do With Integrations

- **Connect GitHub, GitLab, Bitbucket Cloud, Slack, Linear, or DoltHub to Kilo Code** in a few clicks
- **Enable advanced features** like Cloud Agents, Code Reviews, and Kilo Deploy
- **Authorize GitHub, GitLab, or Bitbucket repository access** so Kilo can analyze and work with your code
- **Query Dolt-versioned data** and authorize DoltHub access for Gas Town Wasteland

## Prerequisites

Before connecting:

- You need an account for each platform you want to connect: **GitHub**, **GitLab**, **Bitbucket Cloud**, **Slack**, **Linear**, or **DoltHub**.
- For GitHub: You need permission to install GitHub Apps for the repositories you want Kilo to access.
- For GitLab: You need **Maintainer** role (or higher) on the projects you want to connect.
- For Bitbucket Cloud: You need a **Bitbucket Premium** workspace with permission to manage its integration. Bitbucket Cloud is available for Kilo organization accounts only. For Code Reviews, you need a **Workspace Access Token** with the required permissions; see the [Bitbucket Cloud Code Reviews setup guide](/docs/automate/code-reviews/bitbucket#prerequisites).
- For Slack: You need a Slack workspace where you can install the Kilo app.
- For Linear: You need a Linear workspace where you can install integrations.
- For DoltHub: You need a DoltHub account to authorize the OAuth connection.
- For a Kilo organization, adding a GitHub integration requires the **Owner** or **Admin** role, in addition to permission to install the app on GitHub.

---

## Connecting GitHub

### 1. Open the Integrations Page

Go to your **Personal** or **Organization Dashboard**, and navigate to the [Integrations](https://app.kilo.ai/integrations) tab.

### 2. Start the Connection Flow

1. Click **Configure** on the GitHub panel.
2. You'll be redirected to GitHub to authorize the **Kilo GitHub App**.
3. Select the GitHub account or organization you want to connect.

### 3. Choose Repository Access

GitHub will ask which repositories you want Kilo to access:

- **All repositories** (recommended if you plan to use Cloud Agents or Deploy across multiple projects)
- **Only selected repositories** (choose specific repos)

Click **Install & Authorize** to continue.

### 4. Complete Authorization

Once approved:

- You'll return to the Kilo Integrations page.
- GitHub will show a **Connected** status.
- Your Kilo workspace can now access GitHub repositories securely.

---

## Connecting GitLab

You can connect GitLab using **OAuth** or a **Personal Access Token (PAT)**. Both **GitLab.com** and **self-hosted GitLab instances** are supported.

{% tabs %}
{% tab label="OAuth (GitLab.com)" %}

1. Go to the **Integrations** page:
   - **Personal**: [app.kilo.ai/integrations/gitlab](https://app.kilo.ai/integrations/gitlab)
   - **Organization**: Your organization → Integrations → GitLab
2. Click **Connect GitLab**
3. Authorize the application on GitLab
4. You'll be redirected back to Kilo with the connection active

{% /tab %}
{% tab label="OAuth (Self-Hosted)" %}

For self-hosted GitLab instances using OAuth, you need to register an OAuth application first:

1. In your GitLab instance, go to **Admin Area → Applications** (or **User Settings → Applications**)
2. Create a new application:
   - **Name**: `Kilo Code`
   - **Redirect URI**: `https://app.kilo.ai/api/integrations/gitlab/callback`
   - **Scopes**: `api`, `read_user`, `read_repository`, `write_repository`
   - **Confidential**: Yes
3. Copy the **Application ID** and **Secret**
4. In Kilo, go to the GitLab integration page
5. Enter your **Instance URL**, **Client ID**, and **Client Secret**
6. Click **Connect** and authorize

{% /tab %}
{% tab label="Personal Access Token" %}

1. In GitLab, go to **User Settings → Access Tokens**
2. Create a token with the `api` scope
3. Copy the token
4. In Kilo, go to the GitLab integration page
5. Paste the token (and enter your Instance URL for self-hosted)
6. Click **Connect**

> PAT tokens cannot be refreshed automatically. When your token expires, create a new one in GitLab and reconnect in Kilo.

{% /tab %}
{% /tabs %}

---

## Connecting DoltHub

Use the DoltHub integration page to connect your DoltHub account. Kilo uses this OAuth connection for [Kilo Connect](/docs/code-with-ai/platforms/kilo-connect) and as the default auth method for [Gas Town Wasteland](/docs/code-with-ai/gastown/wasteland).

1. Go to the **Integrations** page:
   - **Personal**: [app.kilo.ai/integrations/dolthub](https://app.kilo.ai/integrations/dolthub)
   - **Organization**: Your organization → Integrations → DoltHub
2. Click **Connect DoltHub**.
3. Approve Kilo on DoltHub.
4. Return to Kilo and confirm DoltHub shows a **Connected** status.

{% image src="/docs/img/integrations/dolthub/connect.png" alt="DoltHub integration page before OAuth connection" width="900" caption="DoltHub integration page in Kilo" /%}

{% image src="/docs/img/integrations/dolthub/authorize.png" alt="DoltHub OAuth authorization screen for Kilo" width="700" caption="DoltHub OAuth authorization screen" /%}

{% image src="/docs/img/integrations/dolthub/connected.png" alt="Connected DoltHub integration page showing api_read_write permission" width="900" caption="Connected DoltHub integration" /%}

To remove the connection, click **Disconnect** from the DoltHub integration page.

---

## What Happens After Connecting

Once your integrations are connected, the following features are enabled in Kilo:

### Cloud Agents

- Run Kilo Code in the cloud from any device
- Auto-create branches and push work continuously
- Work from anywhere while keeping your repo in sync

### Code Reviews

- Automated AI review on every pull request or merge request
- Consistent feedback based on your team's standards
- See the [Code Reviews guide](/docs/automate/code-reviews/overview) for setup

### Kilo Deploy

- Deploy Next.js 14 & 15 apps directly from Kilo
- Trigger rebuilds automatically on push
- Manage deployment logs and history

### DoltHub data access

- Query Dolt-versioned databases from your workspace
- Use DoltHub alongside GitHub or GitLab when a workflow also needs repository access
- Authorize Gas Town Wasteland to fork commons databases, push claims and evidence, and manage DoltHub PRs. Wasteland also supports an advanced API token option when OAuth is not available.

### Bitbucket

Organization accounts can connect Bitbucket Cloud and select its repositories for [Cloud Agent sessions](/docs/code-with-ai/platforms/cloud-agent) on the web or in the mobile app, and for automated [Code Reviews](/docs/automate/code-reviews/bitbucket). Connect Bitbucket from your organization's **Integrations** page using one of two methods:

- **Workspace Access Token** (recommended) — required for automated [Code Reviews](/docs/automate/code-reviews/bitbucket)
- **OAuth** — for organization repository access when a Workspace Access Token is not available; authorize with a dedicated Bitbucket service bot account. An OAuth connection cannot enable Code Reviews.

See the [Bitbucket Cloud Code Reviews setup guide](/docs/automate/code-reviews/bitbucket) for required token permissions and details. Bitbucket is not available for personal accounts.

---

## Managing or Removing the Integration

### GitHub

An organization Owner or Admin can connect multiple GitHub organizations. Click **Add organization** and repeat the installation flow. Each installation has its own connection status, repository scope, selected repository list, and management actions. Personal accounts use a single GitHub connection.

A parent organization and its direct sub-organizations can connect the same GitHub organization. The first organization to connect it keeps the installation's workflows. Each additional organization gets a connection labeled **Agent & assigned Code Review**, which supports Slack, Cloud Agent, and Code Reviews for repositories assigned to it. See [Assign repositories across sub-organizations](/docs/automate/code-reviews/github#assign-repositories-across-sub-organizations).

From the **Integrations** page, click "Manage on GitHub" to:

- View the GitHub account you connected
- Update which repositories Kilo has access to
- Disconnect GitHub entirely
- Reauthorize the app if permissions change

### GitLab

From the **Integrations** page:

- Click **Disconnect** to remove the GitLab connection
- Your tokens are cleared, but webhook configuration is preserved so reconnecting restores your setup

> Disconnecting from Kilo does not revoke OAuth tokens on GitLab's side. You can manually revoke them from **GitLab → User Settings → Applications → Authorized Applications**.

### DoltHub

From the **Integrations** page, open DoltHub to:

- View the connected status
- View granted permissions
- Disconnect DoltHub from Kilo

---

## Troubleshooting

### GitHub

**"I don't see my repositories."**
Ensure the Kilo GitHub App is installed for the correct GitHub org and that repo access includes the repositories you need.

**"My organization blocks third-party apps."**
You may need an admin to approve installing GitHub Apps.

**"Cloud Agents or Deploy can't access my repo."**
Revisit the GitHub app settings and confirm the app has the correct repo scope.

### GitLab

**"No projects listed after connecting."**
Click the refresh button to sync projects from GitLab. Ensure your GitLab account has access to the projects you expect.

**"Permission denied" errors.**
You need **Maintainer role** on the GitLab project for webhook and bot token creation.

**"Token expired."**

- **OAuth**: Tokens refresh automatically. If refresh fails, reconnect from the integration page.
- **PAT**: Create a new token in GitLab and reconnect in Kilo.

**"Self-hosted connection issues."**

- Verify your instance URL is accessible from the internet
- Ensure HTTPS is configured
- Check that OAuth application scopes include all required scopes
- Verify the redirect URI matches: `https://app.kilo.ai/api/integrations/gitlab/callback`

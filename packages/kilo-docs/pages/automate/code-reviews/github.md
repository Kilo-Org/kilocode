---
title: "GitHub Code Reviews"
description: "Set up automated AI code reviews on GitHub pull requests"
---

# GitHub Code Reviews

Kilo's Code Reviews integrate with GitHub via a **GitHub App** to automatically review pull requests with AI. When a PR is opened, updated, or marked ready for review, the Review Agent analyzes the changes and posts feedback directly on the pull request.

## Prerequisites

- A Kilo Code account at [app.kilo.ai](https://app.kilo.ai)
- A GitHub account with access to the repositories you want to review
- Kilo Code credits for AI model usage

## Setup

### Step 1: Install the GitHub App

Connect your GitHub account via the [Integrations page](/docs/automate/integrations#connecting-github). Once connected, return here to configure the Review Agent.

The GitHub App requests the following permissions:

| Permission | Access | Purpose |
|---|---|---|
| Pull requests | Read & Write | Post review comments |
| Repository contents | Read | Analyze code |
| Issues | Read & Write | Post summary comments, reactions |
| Metadata | Read | List repositories |

### Step 2: Configure the Review Agent

1. Go to **Code Reviews**:
   - **Personal**: [app.kilo.ai/code-reviews](https://app.kilo.ai/code-reviews)
   - **Organization**: Your organization → Code Reviews
2. Toggle **Enable AI Code Review** to on
3. Configure your preferences:
   - **AI Model** — Select from available models (default: Claude Sonnet 4.5)
   - **Review Style** — Strict, Balanced, or Lenient
   - **Repository Selection** — All repositories or select specific ones
   - **Focus Areas** — Security, performance, bugs, style, testing, documentation
   - **Use REVIEW.md** — Load repository-specific review guidance, including sub-agent usage, from the base branch
4. Click **Save Configuration**

### Step 3: Open a Pull Request

Once configured, the Review Agent automatically runs when:

| PR Event | Triggers Review |
|---|---|
| PR opened | ✅ Yes |
| New commits pushed to PR | ✅ Yes |
| PR reopened | ✅ Yes |
| Draft PR marked ready | ✅ Yes |
| Draft PR opened | ❌ Skipped |
| PR closed | ❌ No |

## What to Expect

When a review triggers:

1. A 👀 reaction appears on the PR — this means Kilo is reviewing
2. The AI model analyzes the diff and changed files
3. The agent posts:
   - A **summary comment** with overall findings
   - **Inline comments** on specific lines with issues and suggestions
   - Severity tags (critical, warning, info)

### When You Push New Commits

- The previous review is **automatically cancelled** (no stale feedback)
- A new review starts for the latest commit
- If a previous summary comment exists, it is **updated in place**

## Repository Selection

- **All repositories** — Every repo accessible to the GitHub App triggers reviews
- **Selected repositories** — Only repos you choose in the configuration

The repository list is synced from GitHub and can be refreshed from the configuration page.

### Per-repository overrides

Turn automated reviews on or off for an individual repository to override the installation default. For example, disable a noisy repository or enable one repository while the default is off. Repositories with reviews disabled do not start automated reviews for incoming pull requests.

## Assign repositories across sub-organizations

For organizations with one or more [sub-organizations](/docs/collaborate/enterprise/sub-organizations), you can choose which Kilo organization reviews each repository in a shared GitHub organization. The assigned organization runs the review with its own Code Review configuration and credits.

You do not need to move the GitHub App installation to the parent organization. Any organization in the family can hold the installation, whether it is the parent or a sub-organization.

### How assignment works

- The **installation organization** is the Kilo organization that first connected the GitHub organization. It keeps the installation's workflows and reviews every repository that is not assigned elsewhere.
- You can assign a repository to the parent organization or to any of the parent's direct sub-organizations.
- An assigned organization reviews only the repositories assigned to it. Its connection shows the **Agent & assigned Code Review** label and also supports Slack and Cloud Agent.
- Each repository has one reviewing organization at a time.

### Before you assign a repository

The receiving organization must connect the GitHub organization before you can assign a repository to it. Kilo rejects an assignment to an organization that has not connected it.

1. Confirm you are an Owner or Admin of the installation organization or its parent, and of the organization you are assigning to. Parent Owners and Admins inherit this access in each direct sub-organization. Billing Managers cannot assign repositories.
2. Open the organization that will receive the repository and go to **Integrations → GitHub**.
3. Click **Connect GitHub** and attach the same GitHub organization. You must be an active owner of that GitHub organization.

Then enable and configure Code Reviews in the receiving organization, as described in [Step 2](#step-2:-configure-the-review-agent). You can do this before or after assigning repositories, but reviews for assigned repositories do not run until Code Reviews is enabled there.

### Assign a repository

1. Open the installation organization and go to **Integrations → GitHub**.
2. Expand the GitHub organization and find **Code review repository assignment**.
3. For each repository, select the organization that should review it.

To return a repository to the installation organization, select **Installation organization (default)**.

{% callout type="warning" %}
If another organization takes over the GitHub App installation, Kilo removes every repository assignment on that installation. Assign the repositories again afterward.
{% /callout %}

## Troubleshooting

### Reviews are not triggering

1. Verify the GitHub App is installed and has access to the repository
2. Check that reviews are enabled by the installation default or a per-repository override
3. Ensure the repository is in the allowed list (if using "Selected repositories" mode)
4. Check that a per-repository override has not disabled reviews
5. Confirm the PR is not a draft

### Reviews stopped for an assigned repository

Reviews for an assigned repository do not fall back to the installation organization. If the assigned organization cannot run the review, Kilo skips it. Check that the assigned organization:

1. Still has a connected GitHub integration for the same GitHub organization
2. Has Code Reviews enabled
3. Is still the parent or a direct sub-organization in the same family as the installation organization

### Reviews are failing

- Check the Code Reviews page for error details on specific reviews
- Ensure you have sufficient Kilo Code credits
- Very large PRs may time out — consider splitting the change into smaller PRs

### The GitHub App is missing permissions

1. Go to your GitHub Settings → Applications → Kilo GitHub App → Configure
2. Verify the app has the required permissions listed above
3. If permissions were changed, you may need to re-authorize

### Duplicate comments

The system automatically deduplicates reviews for the same PR and commit SHA. If you see duplicate comments, this may be from a previous version — push a new commit to trigger a fresh review.

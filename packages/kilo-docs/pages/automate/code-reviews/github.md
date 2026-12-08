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
   - **Auto-resolve fixed threads** — Resolve Kilo's review threads automatically when a later review confirms the issue is fixed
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

### Sharing one installation across sub-organizations

For Enterprise organizations, a parent can assign repositories from one GitHub App installation to sibling sub-organizations so each reviews its own repositories. See [Share Code Review across sub-organizations](/docs/collaborate/enterprise/sub-organizations#share-code-review-across-sub-organizations).

### Per-repository overrides

Turn automated reviews on or off for an individual repository to override the installation default. For example, disable a noisy repository or enable one repository while the default is off. Repositories with reviews disabled do not start automated reviews for incoming pull requests.

## Troubleshooting

### Reviews are not triggering

1. Verify the GitHub App is installed and has access to the repository
2. Check that reviews are enabled by the installation default or a per-repository override
3. Ensure the repository is in the allowed list (if using "Selected repositories" mode)
4. Check that a per-repository override has not disabled reviews
5. Confirm the PR is not a draft

### Reviews are failing

- Check the Code Reviews page for error details on specific reviews
- Ensure you have sufficient Kilo Code credits
- Very large PRs may time out — consider splitting the change into smaller PRs

### The GitHub App is missing permissions

1. Go to your GitHub Settings → Applications → KiloConnect → Configure
2. Verify the app has the required permissions listed above
3. If permissions were changed, you may need to re-authorize

### Duplicate comments

The system automatically deduplicates reviews for the same PR and commit SHA. If you see duplicate comments, this may be from a previous version — push a new commit to trigger a fresh review.

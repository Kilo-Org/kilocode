---
title: "Custom Modes (Org)"
description: "Create organization-wide custom modes"
---

# Custom Modes (Org)

Custom Modes let you create tailored versions of Kilo's built-in [agents](/docs/code-with-ai/agents/using-agents) for your organization. You can also adjust the settings for Kilo Code's original default modes. You can define a mode's purpose, behavior, and tool access — helping Kilo adapt to your team's unique workflows.

For example, organization members can extend these by creating **Custom Modes** with specialized roles or personalities (e.g. "Documentation Writer" or "Security Reviewer").

{% image src="/docs/img/teams/custom_modes.png" alt="Create a new custom mode tab." caption="Create a new custom mode tab." /%}

## Creating a Custom Mode

1. Go to **Enterprise/Team Dashboard → Custom Modes**.
2. Click **Create New Mode**.
3. Optionally select a **template** (e.g. _User Story Creator_, _Project Research_, _DevOps_).
4. Fill in the following fields:

| Field | Description |
|---|---|
| **Mode Name** | Display name for the new mode (e.g. _Security Reviewer_). |
| **Mode Slug** | A short identifier used internally (e.g. `security-reviewer`). |
| **Role Definition** | Describe Kilo's role and personality for this mode. Shapes how it reasons and responds. |
| **Short Description** | A brief summary shown in the mode selector. |
| **When to Use (optional)** | Guidance for when this mode should be used. Helps the Orchestrator choose the right mode for a task. |
| **Custom Instructions (optional)** | Add behavioral guidelines specific to this mode. |
| **Available Tools** | Select which tools this mode can access: **Read Files**, **Edit Files**, **Use Browser**, **Run Commands**, and **Use MCP**. |
| **File Restriction (optional)** | Shown when **Edit Files** is selected. A regular expression that limits which files the mode can edit. |
| **Restriction Description (optional)** | Shown when **Edit Files** is selected. Explains the file restriction so users understand what the mode can edit. |
| **Organization Auto Route (optional)** | The default model this mode uses when routed through Organization Auto. Select an organization-allowed model or organization custom router, or clear the selection to use the **Organization Auto fallback**. |

5. Click **Create Mode** to save.

{% callout type="info" %}
**Organization Auto routes** are optional. Use them to map a mode to a specific organization-allowed model or [organization custom router](/docs/code-with-ai/agents/auto-model#custom-routers). Only Owners and Admins can edit routes for Enterprise organizations where Organization Auto is available — see [Platform routing mode](/docs/code-with-ai/agents/auto-model#platform-routing-mode) and [Model Access Controls](/docs/collaborate/enterprise/model-access-controls#auto-routing-tab) for details. When Organization Auto is off, saved routes remain stored but are shown as inactive. Members can still override Organization Auto locally.
{% /callout %}

Your new mode appears under **Custom Modes** in the Modes dashboard.

---

## Managing Custom Modes

- **Edit:** Click the edit icon to update any field or tool permissions.
- **Delete:** Click the 🗑️ icon to permanently remove the mode.

You can also list, create, edit, and delete organization modes from the **Custom modes** row in an organization's hub in the [mobile app](/docs/code-with-ai/platforms/mobile#organization-custom-modes-and-groups).

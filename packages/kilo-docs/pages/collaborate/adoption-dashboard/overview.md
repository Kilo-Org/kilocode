---
title: "Overview"
description: "AI Adoption Dashboard overview"
---

# AI Adoption Dashboard Overview

The AI Adoption Dashboard helps engineering leaders understand how deeply and consistently their teams are using AI across development workflows. It provides a single **AI Adoption Score** (0–100) that quantifies organizational AI maturity, plus detailed breakdowns by dimension.

<!-- <img src="/docs/img/ai-adoption/adoption-dashboard.png" alt="Monthly view of the AI Adoption Dashboard"  /> -->

## Who Is It For?

This dashboard is designed for **team leads, engineering managers, and executives** who want to:

- Track AI integration progress across their organization
- Compare teams using a single benchmark number
- Identify low-, medium-, and high-adoption teams
- Quote a simple metric to stakeholders ("We're at 63; we want to be at 80")

## Accessing the Dashboard

1. Navigate to [app.kilo.ai](https://app.kilo.ai) and sign in
2. Select your organization
3. Click the **Usage** tab in the dashboard navigation
4. For **Enterprise** organizations, select the **Overview** tab on the Usage page. The AI Adoption Score card appears at the top of the Overview tab.

## Dashboard Overview

### Main Score Display

The dashboard prominently displays your current AI Adoption Score as a percentage (e.g., "Current: 45%"). This score represents how deeply and consistently your organization uses AI across real development workflows.

### Timeline and Distribution Views

<!-- <img src="/docs/img/ai-adoption/stacked-chart.png" alt="Monthly view of the AI Adoption Dashboard" width="300"  /> -->

The dashboard offers two views, selected with the **Timeline** / **Distribution** selector:

- **Timeline** — A stacked bar chart showing your daily adoption scores over time. The chart uses three colors representing the score's dimensions:
  - **Blue** — Frequency (how often developers use AI)
  - **Green** — Depth (how integrated AI is into development)
  - **Orange** — Coverage (how broadly AI is adopted across the team)
- **Distribution** — A histogram that groups scores into 5-point bands, alongside an anonymized list of users sorted from highest to lowest total score. Only active members with a positive score appear in the list, labeled **User #1**, **User #2**, and so on—never by name.

### Data States

The dashboard shows different messages depending on the available data:

- **New organization or insufficient history** — When there is no recorded activity, or the first activity was fewer than 3 days ago, the dashboard shows a collecting-data message with a **Learn More** drawer that explains what the score requires.
- **No activity in the selected period** — When no activity was recorded in the selected time period, the dashboard indicates that there is no data for that period.
- **No user data in Distribution** — When no active member has a positive score, the **Distribution** view shows its empty state instead of a histogram and user list.
- **Unavailable** — When the source data cannot be read, the dashboard shows an unavailable state instead of scores.

### Time Period Filters

Filter the data by selecting:

- **Today** — Current day
- **Yesterday** — Previous day
- **Past Week** — Last 7 days
- **Past Month** — Last 30 days
- **Past Year** — Last 365 days

### Scope Selector

Use the **Scope** selector in the **Filters & Controls** sidebar to choose which usage to view:

- **Organization context** — **My Usage**, the current organization, a child organization, or **All Organizations**
- **Personal context** — **Personal** or **All Usage**

### Trend Indicators

Four metric cards at the bottom of the dashboard compare the first and last active days in the selected range:

- **Total** — Overall score trend
- **Frequency** — Changes in usage frequency
- **Depth** — Changes in integration depth
- **Coverage** — Changes in team-wide adoption

Trend cards require a selected range of at least 7 days and at least 2 days with activity. Each card displays the percentage change between the first and last active days (e.g., "+2.3%" or "-1.5%") with a directional indicator. A change under 1% is treated as neutral, and a change from zero to a positive value is shown as 100%.

## The Three Dimensions

The AI Adoption Score is composed of three weighted dimensions:

| Dimension | Weight | Question It Answers |
|---|---|---|
| **Frequency** | 40% | How often do developers use AI? |
| **Depth** | 40% | How integrated is AI into actual development? |
| **Coverage** | 20% | How broadly is AI being adopted across the team? |

Click on any dimension card to view detailed analysis and improvement suggestions specific to that dimension.

## Quick Reference: Score Tiers

| Score Range | Tier | Description |
|---|---|---|
| 0–20 | Minimal adoption | AI usage is sporadic or experimental |
| 21–50 | Early adoption | Some developers are using AI regularly |
| 51–75 | Growing adoption | AI is becoming part of team workflows |
| 76–90 | Strong adoption | AI is deeply integrated into development |
| 91–100 | AI-first engineering org | AI is central to how the team ships code |

## Next Steps

- [Understand what each dimension measures](/docs/collaborate/adoption-dashboard/understanding-your-score)
- [Learn strategies to improve your score](/docs/collaborate/adoption-dashboard/improving-your-score)
- [Use the dashboard for team leadership](/docs/collaborate/adoption-dashboard/for-team-leads)

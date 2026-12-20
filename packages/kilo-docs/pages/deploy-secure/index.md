---
title: "Deploy & Secure"
description: "Manage application security with Kilo Code"
---

# {% $markdoc.frontmatter.title %}

{% partial file="deploy-eol.md" /%}

{% callout type="generic" %}
Manage dependency security with AI-powered reviews and scans.
{% /callout %}

## Security Reviews

AI-powered dependency vulnerability triage for your codebase:

- [**Security Reviews**](/docs/deploy-secure/security-reviews) — Contextualize Dependabot alerts with AI
- Syncs your Dependabot alerts and triages them automatically
- Deep codebase analysis to determine if CVEs are actually reachable
- Auto-dismiss non-exploitable findings and sync back to GitHub

### Security Features

- **Automated triage** — AI classifies each alert as Safe to Dismiss, Needs Analysis, or Needs Review
- **Deep analysis** — Full codebase search to check if vulnerable code paths are reachable
- **Auto-dismiss** — Automatically close non-exploitable findings with configurable confidence thresholds
- **SLA tracking** — Set remediation deadlines per severity and monitor compliance

## Get Started

- Enable the [Security Agent](/docs/deploy-secure/security-reviews) to triage your Dependabot alerts

## Best Practices

- **Triage Dependabot alerts** — Let the Security Agent determine which CVEs are actually exploitable
- **Set SLA deadlines** — Track remediation timelines per severity level

---
title: "Credits and Billing"
description: "Questions about credits, billing, and pricing in Kilo Code"
tocDepth: 2
---

# Credits and Billing

This section contains questions about credits, billing, and pricing in Kilo Code.

## Credits

### Why do I have credits, but Kilo shows a low balance or warning?

Kilo credits are not shared between your Personal Account and any Organization you belong to.

If you have credits in one account but are currently using another, Kilo may show a low balance or usage warning.

#### How to fix it

**In the IDE**

In the VS Code Profile view, use the **Account** selector to switch to the account that holds your credits: choose **Personal Account** or the specific Organization. When organization policy applies, the selector is labeled **Organization policy**.

{% image src="/docs/img/faq/credits-environment-selector.png" alt="Account dropdown in the VS Code Profile view showing Organization and Personal choices with OWNER and MEMBER role badges" caption="Use the dropdown to switch between Organization and Personal accounts" /%}

**In the CLI**

In the interactive TUI, run:

```bash
/teams
```

Then choose the account you want to use. The account switcher opens a browser when the selected organization requires fresh authorization or SSO.

For a non-interactive shell, use the `kilo account` commands:

```bash
# Show the current account and organization
kilo account status

# Select an organization by ID
kilo account select-organization <id>

# Select an organization using a device-code challenge
kilo account select-organization <id> --device

# Switch back to your Personal Account
kilo account personal
```

`kilo account select-organization personal` is equivalent to `kilo account personal`.

{% callout type="info" %}
When you switch to your Personal Account or to an organization with a cached or silently minted policy grant, the switch completes without opening a browser. When the organization requires fresh authorization or SSO, Kilo opens a browser, or shows an authorization challenge dialog in `/teams`. In headless, non-TTY, SSH, no-display Linux, browser-failure, or `--device` runs, Kilo automatically uses a device-code challenge and prints a verification URL and one-time code that you approve on another device with the same Kilo account.
{% /callout %}

Account policy restrictions still apply during switches: you cannot leave an organization that is required or locked by policy, and you cannot select a Personal account that is disabled.

For more detail, see [Switch organizations](/docs/getting-started/setup-authentication#switch-organizations) and [Single sign-on (SSO)](/docs/collaborate/enterprise/sso).

#### Why this happens

Each account maintains its own balance and usage tracking to ensure clear billing and access control. Switching accounts ensures Kilo is using the correct credit pool.

## Billing

### Which payment methods does Kilo accept?

Kilo accepts cards, Apple Pay, Google Pay, Link, Klarna, stablecoins, and a range of regional methods such as iDEAL / Wero, Bancontact, Pix, and UPI. The checkout page shows the methods eligible for your location, currency, and purchase type. PayPal is not currently supported.

See [Supported payment methods](/docs/getting-started/adding-credits#supported-payment-methods) for the full list.

### How do I add a VAT number to my invoices?

You can add your VAT number during the credit purchase process.

In the credit purchase window, enable the option “I’m purchasing as a business.”
Once enabled, a field will appear to enter your VAT number.

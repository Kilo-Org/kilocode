---
title: "Adding Credits"
description: "How to add credits to your Kilo Code account"
---

# Adding More Kilo Credits

Once you've used any initial free Kilo Credits, you can easily add more:

- Subscribe to the [Kilo Pass](https://kilo.ai/pricing/kilo-pass), the most cost effective way to add credits.
- Purchase additional credits as a one-time transaction.
- Enable [automatic top-up](https://kilo.ai/features/auto-top-ups), which purchases additional credits when usage or a requested credit-funded service takes your balance below the configured threshold. Auto top-up is available for both individual and organization accounts; viewing your balance or credit expiration alone never triggers a charge.

These options are available to purchase from your [personal profile page](https://app.kilo.ai/profile). Organization owners can manage credits and auto top-up from the [Organization dashboard](https://app.kilo.ai).

You can also use subscriptions or credits you may have purchased directly with an AI provider by adding your keys on the [Bring your own Key (BYOK)](https://app.kilo.ai/byok) settings screen. For setup details and supported providers, see [AI Providers documentation](/docs/ai-providers). If your provider is not yet supported, you can also [directly connect your provider](/docs/getting-started/setup-authentication) in the extension and CLI.

## Supported payment methods

Credit purchases and subscriptions on [app.kilo.ai](https://app.kilo.ai) are processed by Stripe and priced in US dollars. Kilo accepts the following payment methods:

| Type | Payment method | Availability |
|---|---|---|
| Cards | Credit and debit cards | All regions |
| Cards | Korean cards | South Korea |
| Wallet | Apple Pay | All regions |
| Wallet | Google Pay | All regions |
| Wallet | Link | All regions |
| Wallet | Stablecoins and crypto | All regions |
| Wallet | Cash App Pay | United States |
| Wallet | Alipay | China |
| Wallet | WeChat Pay | China |
| Wallet | Kakao Pay | South Korea |
| Wallet | Naver Pay | South Korea |
| Wallet | PAYCO | South Korea |
| Wallet | Samsung Pay | South Korea |
| Buy now, pay later | Klarna | All regions |
| Bank redirect | Bancontact | Belgium |
| Bank redirect | EPS | Austria |
| Bank redirect | iDEAL / Wero | Netherlands |
| Bank transfer | Bank transfers | Europe, United Kingdom, Japan, Mexico, United States |
| Real-time payments | Pix | Brazil |
| Real-time payments | UPI | India |
| Voucher | Multibanco | Portugal |

The checkout page only shows the methods that are eligible for your purchase, so you may see fewer options than this list. Eligibility depends on:

- **Your location and currency.** Regional methods appear only for customers in the listed regions, and some only work when the charge can be made in the local currency.
- **The type of purchase.** Kilo Pass subscriptions and automatic top-up need a payment method that can be charged again later, so methods that require you to approve each payment are not offered there. A one-time credit purchase offers the widest choice.
- **Your device and browser.** Apple Pay and Google Pay appear only on devices and browsers where the wallet is set up.

PayPal is not currently supported. Purchases made through Apple in-app purchase in the Kilo mobile app are billed by Apple rather than through the methods above.

## Transparent Pricing

At Kilo Code, we believe in complete pricing transparency:

- Model inference through Kilo Gateway matches the provider's API rates with no markup.
- We debit your Kilo credits by the amount charged for inference or other metered Kilo services, such as cloud compute.
- $1 of purchased credits funds $1 of usage.
- A 5% payment-processing fee applies when you purchase credits. This fee is charged separately and does not increase your credit balance.

Hourly compute billing for Cloud Agents and Code Review rolls out across individual accounts and organization trials in January 2027, separate from model inference. Teams and Enterprise organizations with a paid subscription pay no hourly compute fee for either product; organizations on a free trial pay the hourly rate. See [cloud compute pricing](https://kilo.ai/pricing#cloud-compute-pricing) for rates and [Kilo Code pricing](https://kilo.ai/pricing) for other charges.

## Credit expiration and spending order

Paid credits expire. Check the terms and any expiration date shown before confirming a purchase.

- **Paid credits:** One-time purchases and automatic top-ups expire one calendar year after purchase, measured in UTC. A February 29 anniversary falls on February 28 in a non-leap year.
- **Apple purchases:** Paid credits purchased through Apple in-app purchase do not expire, including paid credits from remaining Apple subscriptions.
- **Kilo Pass:** Personal and organization Pass paid allotments expire one calendar year after each allotment is issued, including monthly allotments under an annual plan—not one year after the annual payment. Prepaid annual terms keep their previously disclosed terms through the paid term. This policy applies at renewal.
- **Existing balances and purchases:** Existing balances do not acquire a new expiration date. Purchases already completed under previously disclosed terms, including pending store receipts, keep those terms. Promotional and bonus credits keep their separately disclosed deadlines.

Credits with the earliest expiration date are used first, regardless of whether they are paid, promotional, or bonus credits. Credits without an expiration date are used last. Transfers between organizations and payment reversals preserve the original credit terms and deadlines; they do not restart the clock.

Expiration can reduce your available balance, but it never causes an automatic top-up by itself. A later usage request or requested credit-funded service can still trigger an enabled top-up under your settings.

## Future Plans

We're continuously working to improve Kilo Code and expand our offerings:

- Additional LLM providers will be added in the future
- More payment options and other plans are under development

{% callout type="tip" title="Need Help?" %}
If you have any questions about pricing or tokens, please reach out to our [support team](mailto:hi@kilo.ai) or ask in our [Discord community](https://kilo.ai/discord).
{% /callout %}

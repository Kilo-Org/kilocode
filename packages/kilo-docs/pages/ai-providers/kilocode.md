---
title: "Using the Kilo Code Provider"
description: "The built-in Kilo Code provider gives you access to top AI models with one account. Setup and sign-in guide."
sidebar_label: Kilo Code Provider
---

# Using Kilo Code's Built-in Provider

Kilo Code provides its own built-in API provider that gives you access to the latest frontier coding models through a simple registration process. No need to manage API keys from multiple providers - just sign up and start coding.

**Website:** [https://kilo.ai/](https://kilo.ai/)

## Getting Started

When you sign up for Kilo Code, you can start immediately with free models, or add credits to your account to access premium models.

1. **Sign up:** Complete the registration process
2. **Add credits:** Top up your account at [app.kilo.ai](https://app.kilo.ai/profile)
3. **Start Coding:** Use 500+ models including the latest frontier coding models

## Registration Process

Kilo Code offers a streamlined registration that connects you directly to frontier coding models:

1. **Open Kilo Profile:** Open the **Profile** view in the VS Code extension.
2. **Start Sign-In:** Click **Login with Kilo Code**. The extension shows a verification URL, a one-time code, a QR code, and a countdown.
3. **Approve in Your Browser:** Open the verification URL or scan the QR code, sign in with your Kilo account, and enter the one-time code when prompted.
4. **Return to VS Code:** After you approve the sign-in in your browser, the extension completes sign-in automatically.

Remote VS Code windows (SSH, containers, and Codespaces) use the same code-based device authorization and forward approval links to your local browser. For details, see [Authentication](/docs/getting-started/setup-authentication).

<!-- <img src="/img/setting-up/signupflow.gif" alt="Sign up and registration flow with Kilo Code" width="600" /> -->

## Supported Models

Kilo Code provides access to the latest frontier coding models through its built-in provider. The specific models available are automatically updated and managed by the Kilo Code service, ensuring you always have access to the most capable models for coding tasks.

## Kilo Gateway integration

Kilo Code routes requests through the Kilo Gateway for model access, usage tracking, and organization controls. For BYOK setup, provider routing, and full model availability, use the Gateway docs as the source of truth:

- [Kilo Gateway overview](/docs/gateway)
- [Models & Providers](/docs/gateway/models-and-providers)
- [Authentication & BYOK](/docs/gateway/authentication)

## Configuration in Kilo Code

Once you've completed the registration process, Kilo Code is automatically configured:

1. **Automatic Setup:** After successful registration, Kilo Code is ready to use immediately
2. **No API Key Management:** Your authentication is handled seamlessly through the registration process
3. **Model Selection:** Access to frontier models is provided automatically through your Kilo Code account

## Connected Accounts

With the Kilo Code provider, if you sign up with Google you can also connect other sign in accounts - like GitHub - by:

1. Go to your profile
2. Select [**Connected Accounts**](https://app.kilo.ai/connected-accounts)
3. Under "Link a New account" select the type of account to link
4. Complete the OAuth authorization, and you'll see your connected accounts!

If you sign in with a new method whose email already belongs to a Kilo account, Kilo creates a short-lived pending link instead of stopping with an error. It asks you to confirm that you own the existing account before adding the method, using a code sent to the account's email address or a sign-in with a method the account already has. Nothing is attached until you confirm from the same browser or app; an email alone cannot approve the link.

<!-- <img src="/docs/img/kilo-provider/connected-accounts.png" alt="Connect account screen" width="600" /> -->

## Tips and Notes

- **Free Models:** New users can start with free models to explore Kilo Code's capabilities
- **Identity Verification:** The temporary hold system ensures service reliability while preventing misuse
- **Seamless Integration:** No need to manage multiple API keys or provider configurations
- **Latest Models:** Automatic access to the most current frontier coding models
- **Support Available:** Contact [hi@kilo.ai](mailto:hi@kilo.ai) for questions about pricing or tokens

For detailed setup instructions, see [Setting up Kilo Code](/docs/getting-started/setup-authentication).

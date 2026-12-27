---
title: "Service Accounts"
description: "Create and manage organization Service Accounts for background inference and CI/CD"
---

# Service Accounts

Organizations can create dedicated **Service Accounts** (`bot-sa-<uuid>`) for background inference, shared agency or team integrations, and CI/CD pipelines. A Service Account is not tied to a human user and does not consume a billed seat.

## Create a Service Account

Only organization Owners and Admins can create and manage Service Accounts.

1. Open `https://app.kilo.ai/organizations/<org-id>/service-accounts`, replacing `<org-id>` with your organization ID.
2. Or open your organization in [app.kilo.ai](https://app.kilo.ai) and select **Service Accounts** in the organization sidebar.
3. Select **Create Service Account**.
4. Enter the Service Account name, then submit the form.
5. Use the Service Account card to manage its API keys, OIDC trust policies, and spend caps.

{% callout type="note" %}
Service Accounts are listed under **Account** in the organization sidebar. See [Dashboard](/docs/collaborate/teams/dashboard#account-section) for the full sidebar layout.
{% /callout %}

## Access and limits

Service Accounts are built for machine workloads:

- **Inference-only access:** Credentials are restricted to `kilo-gateway:inference`. Service Accounts cannot sign in interactively, access user profiles, or manage organization settings.
- **Per-account spend caps:** Set optional daily and monthly USD limits. Caps use UTC calendar windows and are enforced even on seat-based Teams and Enterprise organizations. Exceeding a cap blocks further paid inference requests while the Service Account remains Active until you raise the cap or usage falls back within it.
- **Instant suspension:** Suspending a Service Account cuts off AI Gateway inference immediately for all of its API keys, Workload OIDC tokens, and OAuth access tokens.

## Credential flows

Choose the flow that matches your workload. Protocol details, token shapes, and request examples live in the [Organization Service Accounts](/docs/gateway/oauth#organization-service-accounts) reference.

| Flow | Best for |
|---|---|
| Third-party OAuth 2.1 | Apps that run org-wide background inference alongside per-user OAuth |
| Workload OIDC token exchange | CI/CD pipelines and cloud workloads without static secrets |
| Identity Assertion JWT Authorization Grant (ID-JAG) | Enterprise IdPs that issue DPoP-bound ID-JAG assertions |
| Service-Account API keys (`kilo_bot_...`) | Environments that cannot use OAuth or external OIDC |

### Third-party OAuth 2.1

Use the standard authorization code flow with `scope=kilo-gateway:inference` only. On the consent screen, the organization Owner or Admin selects their organization and an active Service Account. Issued access and refresh tokens carry `sub: "bot-sa-<uuid>"` and `org: "<org-id>"`, and usage bills to the organization under the Service Account's spend caps.

Service Account consents are separate from personal consents for the same app and organization. Only organization Owners and Admins can approve or maintain a Service Account OAuth grant. If the approving admin loses Owner or Admin status, refresh stops with `400 invalid_grant` until a current organization Admin reconnects.

### Workload OIDC token exchange

CI/CD pipelines and cloud workloads exchange an external OIDC JWT (GitHub Actions, GitLab CI, Google Cloud, AWS, Kubernetes, or any public HTTPS OIDC issuer) for a short-lived Kilo inference token without storing static secrets.

Create a trust policy first, then exchange the workload's OIDC JWT for an inference token. The returned token is clamped to `60`–`600` seconds and to the policy's `max_ttl_seconds`.

### OIDC trust policies

Configure trust policies on the Service Account card:

1. Expand the Service Account and open **OIDC Trust Policies**.
2. Add a policy naming the external `issuer`, expected `audience` (defaults to the Kilo UTS issuer documented in the [OAuth reference](/docs/gateway/oauth#discovery-endpoints)), `subject_pattern` (exact or bounded `*` wildcard), and `max_ttl_seconds` (`60`–`3600`, default `600`).
3. For multi-tenant issuers, pin immutable numeric owner or project IDs in `extra_claims`:
   - GitHub Actions (`https://token.actions.githubusercontent.com`): `repository_id` and `repository_owner_id`
   - GitLab CI (`https://gitlab.com`): `project_id` and `namespace_id`

### Identity Assertion JWT authorization grant

Enterprise IdPs that support `draft-ietf-oauth-identity-assertion-authz-grant` can issue a DPoP-bound ID-JAG and exchange it for an inference token. Trust is evaluated against the Service Account's active **OIDC Trust Policies**.

### Service-Account API keys (`kilo_bot_...`)

Org Owners and Admins can mint long-lived `kilo_bot_...` keys directly inside a Service Account card:

1. Open the Service Account card and find **API Keys (`kilo_bot_`)**.
2. Enter a required **Key Name** for the key.
3. Choose an expiration from 1 to 365 days. The default is 90 days.
4. Click **Mint Bot Key**.
5. Copy the key. It is shown only once.

- An organization can have up to 100 active bot keys.
- Multiple keys can be active per Service Account for zero-downtime rotation, and each is individually revocable.
- Keys belong to the Service Account, so they keep working if the Admin who created them leaves the organization.
- Send `Authorization: Bearer kilo_bot_...` to `https://ai-gateway.kilo.ai/api/v1/...`.

## Next steps

- [Organization Service Accounts reference](/docs/gateway/oauth#organization-service-accounts) — protocol details and request examples
- [Set up authentication](/docs/getting-started/setup-authentication) — compare bot keys with personal access tokens
- [Team management](/docs/collaborate/teams/team-management) — roles and permissions
- [Dashboard](/docs/collaborate/teams/dashboard) — organization sidebar navigation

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

- **Scoped access:** Credentials default to `kilo-gateway:inference`. The Identity Assertion JWT Authorization Grant (ID-JAG) and IdP-federated `client_credentials` flows can also request the MCP scopes `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke` for resource `https://mcp.kiloapps.io/mcp` when the Service Account's OIDC trust policy opts in with `extra_claims.scope` and the verified external token's `scope` claim grants the requested scope. Third-party OAuth 2.1, RFC 8693 workload OIDC token exchange, and `kilo_bot_...` API keys remain limited to `kilo-gateway:inference`. Service Accounts cannot sign in interactively, access user profiles, or manage organization settings.
- **Per-account spend caps:** Set optional daily and monthly USD limits. Caps use UTC calendar windows and are enforced even on seat-based Teams and Enterprise organizations. Exceeding a cap blocks further paid inference requests while the Service Account remains Active until you raise the cap or usage falls back within it.
- **Instant suspension:** Suspending a Service Account cuts off AI Gateway inference immediately for all of its API keys, Workload OIDC tokens, and OAuth access tokens.

## Manage and delete a Service Account

Only organization Owners and Admins can manage Service Accounts. Open the Service Account's card on the **Service Accounts** page to:

- **Update spend caps:** Change the daily and monthly USD limits, or remove them.
- **Suspend:** Cut off AI Gateway inference immediately for all of the Service Account's credentials.
- **Reactivate:** Restore inference access for a suspended Service Account.
- **Delete:** Permanently remove the Service Account.

Deleting a Service Account revokes all credentials associated with it:

- `kilo_bot_...` API keys stop working.
- Workload OIDC trust policies are removed, so new Workload OIDC token exchanges, ID-JAG assertions, and IdP-federated `client_credentials` exchanges fail.
- All Service Account OAuth grants and access tokens are revoked.

## Credential flows

Choose the flow that matches your workload. Protocol details, token shapes, and request examples live in the [Organization Service Accounts](/docs/gateway/oauth#organization-service-accounts) reference.

| Flow | Best for |
|---|---|
| Third-party OAuth 2.1 | Apps that run org-wide background inference alongside per-user OAuth |
| Workload OIDC token exchange | CI/CD pipelines and cloud workloads without static secrets |
| Identity Assertion JWT Authorization Grant (ID-JAG) | Enterprise IdPs that issue DPoP-bound ID-JAG assertions |
| IdP-federated `client_credentials` | IdP-managed workloads using OIDC trust policies with optional MCP scope opt-in |
| Service-Account API keys (`kilo_bot_...`) | Environments that cannot use OAuth or external OIDC |

### Third-party OAuth 2.1

Use the standard authorization code flow with `scope=kilo-gateway:inference` only. On the consent screen, the organization Owner or Admin selects their organization and an active Service Account. Issued access and refresh tokens carry `sub: "bot-sa-<uuid>"` and `org: "<org-id>"`, and usage bills to the organization under the Service Account's spend caps.

Service Account consents are separate from personal consents for the same app and organization. Only organization Owners and Admins can approve or maintain a Service Account OAuth grant. If the approving admin loses Owner or Admin status, refresh stops with `400 invalid_grant` until a current organization Admin reconnects.

### Workload OIDC token exchange

CI/CD pipelines and cloud workloads exchange an external OIDC JWT (GitHub Actions, GitLab CI, Google Cloud / GKE, AWS EKS / Kubernetes, CircleCI, Bitbucket Pipelines, Azure / Entra ID, Vercel, Terraform Cloud, or any public HTTPS OIDC issuer) for a short-lived Kilo inference token without storing static secrets.

Create a trust policy first, then exchange the workload's OIDC JWT for a `kilo-gateway:inference` token. The returned token is clamped to `60`–`600` seconds and to the policy's `max_ttl_seconds`. This flow does not accept MCP scopes; use ID-JAG or IdP-federated `client_credentials` for `kilo-mcp:catalog.read` and `kilo-mcp:catalog.invoke`.

### OIDC trust policies

Configure trust policies on the Service Account card:

1. Expand the Service Account and open **OIDC Trust Policies**.
2. Add a policy naming the external `issuer`, expected `audience` (defaults to the Kilo UTS issuer documented in the [OAuth reference](/docs/gateway/oauth#discovery-endpoints)), `subject_pattern` (exact or bounded `*` wildcard), and `max_ttl_seconds` (`60`–`3600`, default `600`).
3. Choose an **Identity Provider Preset** to pre-fill the issuer, audience hints, and starter `extra_claims`. Select **Custom HTTPS OIDC Issuer** to enter values manually.

| Preset | Pre-filled `issuer` | Audience notes and starter `extra_claims` |
|---|---|---|
| GitHub Actions | `https://token.actions.githubusercontent.com` | Starter `repository_id` and `repository_owner_id` rows. |
| GitLab CI | `https://gitlab.com` | Starter `project_id` and `namespace_id` rows. |
| Google Cloud / GKE | `https://accounts.google.com` | Pre-fills an optional starter `email` row; backend pinning does not require `extra_claims`. |
| AWS EKS / Kubernetes | Your cluster's OIDC issuer URL | Enter your EKS or Kubernetes service account issuer. |
| CircleCI | `https://oidc.circleci.com/org/<org-id>` | Set `audience` to your CircleCI organization ID or the audience configured for the job. |
| Bitbucket Pipelines | `https://api.bitbucket.org/2.0/workspaces/<workspace>/pipelines-config/identity/oidc` | Set `audience` to the workspace ARI (`ari:cloud:bitbucket::workspace/<workspace-id>`) or your configured audience. |
| Azure / Entra ID | `https://login.microsoftonline.com/<tenant-id>/v2.0` | Starter `tid` row; set `audience` to your app's client ID or `api://` URI. |
| Vercel | `https://oidc.vercel.com/<team-slug>` | Enter your Vercel team's issuer and audience. |
| Terraform Cloud | `https://app.terraform.io` | Starter `terraform_organization_id` row. |
| Custom HTTPS OIDC Issuer | None | Enter any public HTTPS issuer, audience, and `extra_claims`. |

4. For multi-tenant issuers, the policy's `subject_pattern` and `extra_claims` must satisfy these pinning rules:
   - **GitHub Actions** (`https://token.actions.githubusercontent.com`): `subject_pattern` must match `repo:<owner>/<repo>:` or the immutable form `repo:<owner>@<owner-id>/<repo>@<repo-id>:`. `extra_claims` must include digits-only `repository_id` and `repository_owner_id`, and any `@<owner-id>` or `@<repo-id>` embedded in `subject_pattern` must match the corresponding `extra_claims` value.
   - **GitLab CI** (`https://gitlab.com`): `subject_pattern` must match `project_path:<group>/<project>:ref_type:` (nested groups are supported). `extra_claims` must include digits-only `project_id` and `namespace_id`.
   - **Google Cloud / GKE** (`https://accounts.google.com`): `subject_pattern` must be an exact 10–30 digit numeric subject ID with no wildcards. The backend does not require `extra_claims`; the UI preset pre-fills an optional `email` row.
   - **Terraform Cloud** (`https://app.terraform.io`): `subject_pattern` must match `organization:<org>:`, and `extra_claims` must include a non-empty `terraform_organization_id` (not required to be numeric).
5. To authorize MCP scopes for ID-JAG or IdP-federated `client_credentials` exchanges, add the desired Kilo workload or MCP scope(s) to the policy's `extra_claims.scope`. Once `extra_claims.scope` names any Kilo workload or MCP scope, it acts as an allowlist across all of them, so include `kilo-gateway:inference` as well if the same policy should still authorize inference. Policies without `extra_claims.scope`, or with only non-Kilo customer-defined values, authorize only `kilo-gateway:inference`.

### Identity Assertion JWT authorization grant

Enterprise IdPs that support `draft-ietf-oauth-identity-assertion-authz-grant` can issue a DPoP-bound ID-JAG and exchange it at `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` for an inference token by default or for an opted-in MCP token when both the Service Account's **OIDC Trust Policies** and the assertion's `scope` claim authorize the requested scope.

For resource `https://mcp.kiloapps.io/mcp`, omitting `scope` defaults to `kilo-mcp:catalog.read`; `kilo-mcp:catalog.invoke` must be requested explicitly. The verified external token's `scope` claim must explicitly include the requested scope.

IdP-federated `client_credentials` exchanges use the same OIDC trust policies and accept the same MCP scope opt-in.

### Service-Account API keys (`kilo_bot_...`)

Org Owners and Admins can mint long-lived `kilo_bot_...` keys directly inside a Service Account card:

1. Open the Service Account card and find **API Keys (`kilo_bot_`)**.
2. Enter a required **Key Name** for the key.
3. Choose an expiration from 1 to 365 days. The default is 90 days.
4. Click **Mint Bot Key**.
5. Copy the key. It is shown only once.

- An organization can have up to 100 active bot keys.
- Multiple keys can be active per Service Account for zero-downtime rotation, and each is individually revocable.
- Keys minted here are bound to their Service Account; organization bot keys created before Service Accounts existed are legacy unbound keys. If the creator of an unbound organization bot key leaves the organization or is demoted from Owner or Admin, the key is flagged and stops after a 7-day grace window unless an organization Owner or Admin keeps it. Bot keys bound to a Service Account survive their creator's departure or demotion.
- Send `Authorization: Bearer kilo_bot_...` to `https://ai-gateway.kilo.ai/api/v1/...`.
- Bot keys are limited to `kilo-gateway:inference` and cannot request MCP scopes.

## Next steps

- [Organization Service Accounts reference](/docs/gateway/oauth#organization-service-accounts) — protocol details and request examples
- [Set up authentication](/docs/getting-started/setup-authentication) — compare bot keys with personal access tokens
- [Team management](/docs/collaborate/teams/team-management) — roles and permissions
- [Dashboard](/docs/collaborate/teams/dashboard) — organization sidebar navigation

---
title: "Audit Logs"
description: "Track and audit team activity"
---

# Audit Logs

Audit Logs are an Enterprise feature. They record key actions that occur in the management of your Kilo seats, including user logins, adding or removing models, providers, and modes, and role changes.

Audit logs are available only to **Enterprise Owners**. On the web **Audit Logs** page, Enterprise Owners can view and filter logs. In the [mobile app](/docs/code-with-ai/platforms/mobile#organization-management) and through the audit logs API, Enterprise Owners can read logs read-only.

## Viewing Audit Logs

Go to **Enterprise Dashboard → Audit Logs** to view a searchable history of all organization events.
Use filters to narrow down results by action, user, or date range.

{% image width="900" height="551" alt="Audit-log-dashboard" src="https://github.com/user-attachments/assets/41fcf43f-4a47-4f47-a3d9-02d20a6427a6" /%}

## Filters

| Filter | Description |
|---|---|
| **Search** | Free-text search across log entries. |
| **Actions** | Choose one or more events to view. You can also click the **+** action filter on a row to filter by that event. |
| **Actor Email** | Filter by the user who performed the action. |
| **Start / End Date** | Specify a date and time range to view logs within that period. |

Multiple filters can be used together for precise auditing.

## Log Details

Each event includes:

| Field | Description |
|---|---|
| **Time** | When the action occurred (shown in your local timezone). |
| **Action** | The event type (e.g. `user.login`, `settings.change`). |
| **Actor** | The user who performed the action. |
| **Details** | Context or additional data related to the event (e.g. models added or removed). |

## Logged Events

Here is the list of events included in the Kilo Code audit logs:

- **Organization**: Create, Settings Change (including renames, with the old and new name), Automatic Settings Change (`settings.auto_change`), Purchase Credits, Promotional Credit Granted (`promo_credit_granted`), Distribute Funds to Child Organizations (`funds.distribute_to_children`), Generate Token (`token.generate`)
- **Billing Details**: Update billing customer and tax IDs
- **Organization Member**: Remove, Change Role, Admin Add (`member.admin_add`), Auto Join (`member.auto_join`)
- **User & Invitations**: Login, Accept Invite, Send Invite, Revoke Invite, Link Sign-In Method, Unlink Sign-In Method
- **[Custom Modes](/docs/collaborate/teams/custom-modes-org)**: Create, Update, Delete
- **Groups & Policies**: Create, Update, Delete groups and named policies, Set Group Members (`group.members.set`), Set Member Group Memberships (`group.member_groups.set`), Set Group Policy (`group.policy.set`), Remove Group Policy (`group.policy.remove`), Set Default Group Policy (`group.default_policy.set`), Remove Default Group Policy (`group.default_policy.remove`)
- **Guardrails**: Create, Update, Delete
- **[SSO & Directory Sync](/docs/collaborate/enterprise/sso)** (Enterprise only): Auto Provision, Set Domain, Remove Domain, Directory Bind, Directory Unbind
- **Domain Claims**: Create, Verify, Lose Verification, Remove, Cleanup Started, Cleanup Completed, Cleanup Failed
- **Code Indexing & Webhooks**: Code Index Delete, Webhook Trigger Update

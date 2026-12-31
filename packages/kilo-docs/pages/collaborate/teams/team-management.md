---
title: "Team Management"
description: "Add and manage team members in Kilo Code"
---

# Managing Your Team

Team roles are _Owner_, _Admin_, _Billing Manager_, and _Member_.

| Role | Permissions |
|---|---|
| **Owner** | Full administrative and billing oversight, including seat allocation and provider/model selection. Only Owners can grant the Owner role or manage another Owner's membership or pending Owner invitations. |
| **Admin** | Full organization and billing management authority, matching Owners except that Admins cannot grant the Owner role or manage Owners or pending Owner invitations. |
| **Billing Manager** | Manages billing, invites Members only, and assigns parent-organization members to child teams. Cannot invite elevated roles, change roles, remove members, or revoke or resend invitations. |
| **Member** | Standard usage access to the Kilo Code extension and their own usage data in the [usage dashboard](/docs/collaborate/teams/analytics). |

## Seat Capacity

Seat limits depend on the member's role:

- Active human members and unexpired pending invitations in the **Owner**, **Admin**, or **Member** roles each consume a seat. Bot and service-account users do not consume seats.
- **Billing Managers** do not consume a seat, whether active or invited.
- On plans that enforce seat capacity (Teams with seat requirements enabled; Enterprise invitations are not seat-gated), inviting a seat-consuming role or changing a Billing Manager to a seat-consuming role requires an available seat.
- Owners and Admins can still invite Billing Managers even when all paid seats are in use.
- Removing a seat-consuming member frees their seat immediately.

## Adding Team Members

1. **Navigate to your profile page**, open **Your Organizations**, and select **View details** next to the team you want to manage to open its Organization page
2. **Click "Invite Member"** button
3. **Enter the team member's email address**
4. **Select an initial role** from the available options
5. Click **Send Invitation**

{% image src="/docs/img/team-management/invite-member.png" alt="invite-member" width="619" caption="invite-member" /%}

Inviting a member to a sub-organization requires that the invitee is a current human member of the live parent organization, both when the invitation is created and when it is accepted.

### SSO-Enforced Organizations

When an organization requires [Single Sign-On (SSO)](/docs/collaborate/enterprise/sso), invitations and membership follow additional domain-closed rules:

- **Domain-restricted invitations**: You can invite only email addresses in the organization's effective SSO email domains. Invitations to external domains are rejected, and invitees cannot accept an invitation from an email address outside those domains.
- **SSO acceptance required**: Same-domain invitations must be accepted through the organization's SSO provider using the invited email address.
- **Fail-closed acceptance**: Acceptance checks the current effective SSO policy. It fails if SSO is no longer required, the SSO authority changes, or the invitee's domain no longer matches.
- **Pending invitations**: Ordinary pending invitations become unusable once SSO is required for the organization.
- **Enablement and domain changes**: You cannot enable SSO, narrow the SSO domains, or attach a sub-organization to an SSO-enforced parent while existing non-bot human members fall outside the resulting SSO domains. Adding an SSO domain to an organization that already enforces SSO remains allowed.

## Assigning Members to Child Teams

Owners, Admins, and Billing Managers can assign active human members of a parent organization to that organization's direct child teams. Members cannot assign child teams.

To assign a parent-organization member to child teams:

1. **Navigate to the parent organization's Organization page** (profile page → **Your Organizations** → **View details**)
2. **Find the active member** in the **Active members** row
3. **Select Edit member**
4. **Under Child teams**, select the checkboxes for the direct child teams you want to add the member to
5. Save your changes

Assigning a member adds them to each selected child team as a **Member** without changing their parent-organization membership or role.

Rules for child-team assignments:

- Existing elevated child-team memberships (**Owner**, **Admin**, or **Billing Manager**) are locked from the parent organization's Organization page. Manage those memberships in the child team itself.
- Plain **Member** child-team assignments can be added or removed from the parent Organization page.
- Adding a member to a child team requires an available seat when that child team enforces seat capacity.
- Changes apply immediately.

## Removing Team Members

When team members leave:

1. **Navigate to the team's Organization page** (profile page → **Your Organizations** → **View details**)
2. **Find the departing member**
3. **Select Edit member** next to the member
4. **Click Delete**, then **Confirm**
5. **Seat becomes available** immediately

## Changing Team Member Roles

Promote or demote team members as needed:

1. **Locate the team member** on the team's Organization page
2. **Select Edit member** for the active member
3. **Select a new role** from the role dropdown

The change applies immediately. There is no confirmation dialog and no email notification.

Role changes have these constraints:

- You cannot change your own role.
- Admins cannot modify Owners or assign the Owner role.
- Changing a Billing Manager to a seat-consuming role requires an available seat when seat capacity is enforced.

### Viewing Team Status

The team's Organization page shows:

- **Active members**
- **Pending invitations** awaiting acceptance

## Next Steps

- [Understand billing and credits](/docs/collaborate/teams/billing)
- [Explore usage analytics](/docs/collaborate/teams/analytics)
- [Learn about team roles and permissions](/docs/collaborate/teams/team-management)

Effective team management ensures your organization maximizes the benefits of AI-assisted development while maintaining cost control and security.

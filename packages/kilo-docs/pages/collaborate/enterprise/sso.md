---
title: "SSO"
description: "Configure Single Sign-On for your organization"
---

# SSO

Kilo Enterprise lets your organization securely manage access using **Single Sign-On (SSO)**. With SSO enabled, team members can sign in to Kilo using your company's existing identity provider, such as Okta, Github, Google Workspace, etc.

{% callout type="warning" %}
**IDP-initiated logins are not currently supported.** Users must navigate to the [Kilo Web App](https://app.kilo.ai) to log in. Logging in directly from your identity provider's dashboard is not supported at this time.
{% /callout %}

## Prerequisites

You’ll need:

- Admin or Owner permissions for your Kilo organization.
- Access to your **Identity Provider (IdP)** (e.g. Okta, Google Workspace, Azure AD).

## Initiating SSO Configuration

### 1. Open [Organization](https://app.kilo.ai/organizations) Dashboard

Find the Single Sign-On (SSO) Configuration panel, and click "Set up SSO":
{% image width="822" height="288" alt="Set-up-SSO screen" src="https://github.com/user-attachments/assets/b6ca5f83-4533-4d41-bcb1-0038b645c030" /%}

### 2. Submit the SSO Request Form

Fill in your contact information and someone from our team will reach out soon to help you configure SSO.

## Implementing SSO Configuration

Once the Kilo team has enabled SSO for your organization, your named admin will get an email from WorkOS to configure SSO.

{% callout type="warning" %}
**Save domain policy for last.**

If you configure domain policy before setting up SSO, you may lock users out of Kilo.
{% /callout %}

Your admin will need to use the WorkOS link to:

### 1. Configure your Identity Provider in WorkOS

Find the Metadata in your Identity Provider and apply that configuration in WorkOS.

### 2. Configure WorkOS in your Identity Provider

Copy the Service Provider details (Entity ID, ACS URL, and Metadata) from the WorkOS dashboard and apply them in your Identity Provider.

### 3. Configure Policy and Domain Settings in WorkOS

1. Set the organization policy and user provisioning settings according to your organization's needs.
2. Configure domain policy and domain verification in WorkOS.

[Verified-domain auto-join](/docs/collaborate/teams/team-management#joining-automatically-with-a-verified-domain) is separate from SSO domain policy. It adds users with a matching email domain to your organization and does not require SSO.

After enabling SSO:

- Invite new users with their company email domain.
- Manage team access and roles from the **[Organization](/docs/collaborate/adoption-dashboard/overview)** tab.
- View user activity across the team in the **[Audit Logs](/docs/collaborate/enterprise/audit-logs)** tab

## Directory Sync (SCIM)

Alongside SSO, Kilo Enterprise supports directory sync (SCIM) through WorkOS. With Directory Sync enabled, your identity provider drives provisioning: Kilo creates accounts, assigns people to sub-organizations, and removes access as your directory changes, so you don't need to invite or remove each person by hand.

### How your directory maps to Kilo

| In your identity provider | In Kilo |
|---|---|
| Directory | Your parent organization |
| Directory group | A [sub-organization](/docs/collaborate/enterprise/sub-organizations) under that parent |
| Directory user | A Kilo user account |
| Group membership | Membership in the group's sub-organization and in the parent organization |

Directory groups are not the same thing as the groups used for [Model Access Controls](/docs/collaborate/enterprise/model-access-controls). A directory group always maps to a sub-organization, and Directory Sync does not create or change model access groups.

Because sub-organizations are one level deep, every directory group becomes a direct sub-organization of the parent. Groups cannot nest.

### Set up Directory Sync

Set up [SSO](#initiating-sso-configuration) first. Directory Sync uses the same WorkOS organization and the same domains.

1. Ask the Kilo team to enable Directory Sync for your organization.
2. Open the WorkOS Directory Sync setup. While SSO setup is in progress, Owners and Admins can select **Set up** next to **Directory Sync** in the Single Sign-On (SSO) card on the [Organization](https://app.kilo.ai/organizations) dashboard. If you don't see that option, the Kilo team sends you a setup link.
3. Follow the WorkOS instructions to connect your identity provider's SCIM integration.
4. In your identity provider, assign the users and push the groups you want in Kilo.

Directory Sync attaches to the organization you configured SSO for. Your existing members, sub-organizations, credits, and settings stay in place.

When you push a directory group, Kilo matches it to a sub-organization by name:

- **One existing sub-organization has the same name.** The group takes over that sub-organization instead of creating a duplicate. Its existing members stay, and from then on the group adds and removes members. The comparison ignores letter case and leading or trailing spaces, and only considers sub-organizations of your parent organization that no other group manages.
- **No sub-organization has that name.** The group creates a new sub-organization.
- **More than one sub-organization has that name.** Kilo skips the group, because it cannot tell which one you mean. Rename the duplicates so the name is unique, then ask the Kilo team to re-sync the group.

Sub-organizations whose names match no group stay outside Directory Sync. To have a group manage a sub-organization with a different name, rename one of them to match before you push the group, or ask the Kilo team to bind them.

{% callout type="warning" %}
Check your sub-organization names before you push groups. A group with the same name as an existing sub-organization starts managing its membership as soon as the group syncs.
{% /callout %}

### What Directory Sync changes

Changes in your identity provider are usually applied in Kilo within a few minutes.

| Change in your identity provider | Result in Kilo |
|---|---|
| A group is created | The group takes over the sub-organization with the same name, or creates a new one under the parent organization. |
| A group is renamed | The sub-organization is renamed to match. |
| A group is deleted | The sub-organization Directory Sync created is deleted. A sub-organization that existed before the group took it over is kept and only stops being managed by the directory. |
| A user is created or reactivated | A Kilo account is created for the user, or an existing account with that address is linked. See [Email domains](#email-domains). |
| A user's name or email changes | The linked Kilo account is updated. An email change signs the account out of its browser sessions. |
| A user is added to a group | The user becomes a Member of that sub-organization and of the parent organization. |
| A user is removed from a group | The user is removed from that sub-organization. When the user leaves their last directory group, they are also removed from the parent organization. |
| A user is deactivated or deleted | The user is removed from the parent organization and from every sub-organization this directory manages. The Kilo account itself is not deleted. |

Keep these behaviors in mind:

- **Your directory is the source of truth for membership.** If you remove someone in Kilo while they are still in the directory group, Directory Sync adds them back the next time your identity provider asserts the membership. Remove people in your identity provider instead.
- **Synced users join as Members.** Directory Sync does not assign Owner, Admin, or Billing Manager roles. Change roles in Kilo after the user is provisioned.
- **Directory Sync only acts on people in your directory.** Someone you add by hand who is not a directory user is never removed by Directory Sync, even from a sub-organization that a group manages. A directory user you add by hand to a managed sub-organization stays there until your identity provider removes them from that group, or deactivates or deletes them. Deactivation and deletion remove every membership under the directory, including ones you added by hand.
- **Unmanaged organizations are never touched.** Directory Sync does not change memberships in sub-organizations that are not bound to a directory group, or in other organizations.
- **Per-user settings do not survive removal.** Removing a user from a sub-organization also removes their model access group assignments there. Adding them back does not restore those assignments.

### Email domains

Directory Sync creates or links an account only when the user's email domain belongs to your organization. Kilo accepts a domain when it is either:

- One of your organization's SSO domains, or
- A domain your WorkOS organization lists as verified.

An organization can have more than one SSO domain, so a single directory can provision people across every mail domain you route through it.

A user whose address is on any other domain is skipped. Kilo does not create an account for them and does not link an existing one. To fix this, verify the domain in WorkOS or ask the Kilo team to add it as an SSO domain, then ask the Kilo team to re-sync the affected users.

{% callout type="warning" %}
**Linking converts an existing account to SSO.** If someone already has a Kilo account with an address your directory provisions, that account is linked to your directory user. Its other sign-in methods are removed, its browser sessions are signed out, and the user signs in through your identity provider from then on.
{% /callout %}

Each Kilo account can be linked to one directory user. If your directory sends a second user for an account that is already linked, or an address another account already holds, Kilo skips that user.

### Disconnect Directory Sync

When you delete the directory connection:

- Organizations and sub-organizations that Directory Sync created are deleted.
- Organizations that existed before Directory Sync, and sub-organizations that a group took over, are kept with their members. They stop being managed by the directory.
- User accounts are not deleted.

{% callout type="warning" %}
If Directory Sync created your parent organization, sub-organizations you created by hand under it are not deleted, but members on your SSO domains cannot sign in to them after the parent is deleted. Contact the Kilo team before you disconnect so those sub-organizations can be moved first.
{% /callout %}

## Signing in with SSO

When you open an SSO sign-in link, Kilo checks whether your browser is already signed in to Kilo with a different address than the one the link requests. If the addresses differ, sign-in stops and Kilo shows a **Wrong account signed in** page instead of continuing. The page names the address the app requested and the address currently signed in, with a single button that signs out of the current browser session and returns you to SSO sign-in for the expected address. The switch keeps the original callback path and device code, so sign-in completes for the right account once you sign in with it. A matching address continues to the callback path unchanged.

Kilo trims spaces and ignores case when comparing addresses. A request without an `email` keeps the previous behavior, and an explicit `email` in the sign-in URL takes precedence over a remembered returning-user address when the form is prefilled.

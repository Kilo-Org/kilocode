import type { OrganizationSwitchResultMessage, ProfileData } from "../../types/messages"

export function allowsPersonal(data: ProfileData | null | undefined): boolean {
  const personal = data?.profile.hasPersonalAccount
  return data?.policyOrganization === true ? personal === true : personal !== false
}

/**
 * A policy account with no selection, no Personal and organizations to choose from (an organization-only or locked
 * account after a fresh sign-in): it owes a pick, which is not an unavailable account.
 */
export function needsOrganization(data: ProfileData | null | undefined): boolean {
  return (
    data?.policyOrganization === true &&
    (data.currentOrgId ?? null) === null &&
    !allowsPersonal(data) &&
    (data.profile.organizations?.length ?? 0) > 0
  )
}

export function switchError(result: OrganizationSwitchResultMessage, t: (key: string) => string, policy: boolean) {
  if (result.reason === "denied") return t("profile.policyOrganization.denied")
  if (result.reason === "expired") return t("profile.policyOrganization.expired")
  if (result.reason === "account_mismatch") return t("profile.policyOrganization.accountMismatch")
  return result.error?.trim() || (policy ? t("profile.policyOrganization.switchFailed") : t("profile.switchFailed"))
}

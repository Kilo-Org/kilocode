import type { OrganizationSwitchResultMessage, ProfileData } from "../../types/messages"

export function allowsPersonal(data: ProfileData | null | undefined): boolean {
  const personal = data?.profile.hasPersonalAccount
  return data?.policyOrganization === true ? personal === true : personal !== false
}

export function switchError(result: OrganizationSwitchResultMessage, t: (key: string) => string, policy: boolean) {
  if (result.reason === "denied") return t("profile.policyOrganization.denied")
  if (result.reason === "expired") return t("profile.policyOrganization.expired")
  if (result.reason === "account_mismatch") return t("profile.policyOrganization.accountMismatch")
  return result.error?.trim() || (policy ? t("profile.policyOrganization.switchFailed") : t("profile.switchFailed"))
}

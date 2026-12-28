/**
 * Kilo Gateway Profile Dialog
 *
 * Displays user profile information with a clickable usage details link.
 */

import { useKeyboard } from "@opentui/solid"
import { useTheme } from "@tui/context/theme"
import { useDialog } from "@tui/ui/dialog"
import { Link } from "@tui/ui/link"
import { TextAttributes } from "@opentui/core"
import type { KilocodeProfile, KilocodeBalance } from "@kilocode/kilo-gateway"
import { profileOrganization, profilePersonalDisabled, selectOrganization } from "@tui/kilocode/policy"

interface DialogKiloProfileProps {
  profile: KilocodeProfile
  balance: KilocodeBalance | null
  balanceScope?: "organization" | "personal"
  currentOrgId?: string | null
  policyOrganization?: boolean
}

export function DialogKiloProfile(props: DialogKiloProfileProps) {
  const { theme } = useTheme()
  const dialog = useDialog()

  useKeyboard((evt: any) => {
    if (evt.name === "return") {
      dialog.clear()
    }
  })

  // Get current organization info
  const currentOrg =
    props.currentOrgId && props.profile.organizations
      ? props.profile.organizations.find((org) => org.id === props.currentOrgId)
      : null
  const allowsPersonal = () =>
    props.policyOrganization === true
      ? props.profile.hasPersonalAccount === true
      : props.profile.hasPersonalAccount !== false
  const unavailable = () =>
    Boolean(
      (props.currentOrgId && !currentOrg) ||
        (props.policyOrganization === true && !allowsPersonal() && (props.profile.organizations?.length ?? 0) === 0),
    )
  const needsOrganization = () =>
    !unavailable() &&
    props.policyOrganization === true &&
    !props.currentOrgId &&
    !allowsPersonal() &&
    (props.profile.organizations?.length ?? 0) > 0
  const teamDisplay = () =>
    currentOrg
      ? `${currentOrg.name} (${currentOrg.role})`
      : unavailable()
        ? "Unavailable account"
        : needsOrganization()
          ? selectOrganization
          : allowsPersonal()
            ? "Personal"
            : "No organization selected"

  const balanceDisplay =
    props.balance && props.balance.balance !== undefined && props.balance.balance !== null
      ? `$${props.balance.balance.toFixed(2)}`
      : null

  // Generate usage URL based on organization context
  const usageUrl = props.currentOrgId
    ? `https://app.kilo.ai/organizations/${props.currentOrgId}/usage-details`
    : "https://app.kilo.ai/usage"

  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          Kilo Gateway Profile
        </text>
        <text fg={theme.textMuted}>esc</text>
      </box>
      <box paddingBottom={1}>
        {props.profile.name && <text fg={theme.text}>Name: {props.profile.name}</text>}
        {props.profile.email && <text fg={theme.text}>Email: {props.profile.email}</text>}
        <text fg={theme.text}>Team: {teamDisplay()}</text>
        {props.policyOrganization && (
          <box marginTop={1}>
            <text fg={theme.text}>{profileOrganization}</text>
            <text fg={theme.textMuted}>
              The selected organization determines local policy and which Kilo Gateway models are available.
            </text>
            {!allowsPersonal() && <text fg={theme.textMuted}>{profilePersonalDisabled}</text>}
          </box>
        )}
        {balanceDisplay && (
          <text fg={theme.text}>
            {props.balanceScope === "personal" || (props.balanceScope === undefined && props.currentOrgId)
              ? "Personal balance"
              : "Balance"}
            : {balanceDisplay}
          </text>
        )}
        <box marginTop={1}>
          <box flexDirection="row">
            <text fg={theme.text}>Usage Details: </text>
            <Link href={usageUrl} fg={theme.primary}>
              {usageUrl}
            </Link>
          </box>
        </box>
      </box>
      <box flexDirection="row" justifyContent="flex-end" paddingBottom={1}>
        <box paddingLeft={3} paddingRight={3} backgroundColor={theme.primary} onMouseUp={() => dialog.clear()}>
          <text fg={theme.selectedListItemText}>ok</text>
        </box>
      </box>
    </box>
  )
}

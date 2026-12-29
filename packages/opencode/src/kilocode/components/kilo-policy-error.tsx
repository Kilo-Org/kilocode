import { SplitBorder } from "@tui/ui/border"
import { useTheme } from "@tui/context/theme"
import { profileOrganization } from "@tui/kilocode/policy"

export function KiloPolicyErrorCard(props: { message: string }) {
  const { theme } = useTheme()

  return (
    <box
      border={["left"]}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
      backgroundColor={theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.error}
      flexShrink={0}
    >
      <text fg={theme.text}>{profileOrganization}</text>
      <text fg={theme.textMuted}>{props.message}</text>
    </box>
  )
}

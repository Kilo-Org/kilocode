import { Card } from "@kilocode/kilo-ui/card"
import { Icon } from "@kilocode/kilo-ui/icon"
import type { Component, JSX } from "solid-js"

export const SettingsInfoNotice: Component<{ children: JSX.Element }> = (props) => (
  <Card variant="info" role="status">
    <div class="settings-info-notice">
      <Icon name="info" size="small" />
      <div class="settings-info-notice-message">{props.children}</div>
    </div>
  </Card>
)

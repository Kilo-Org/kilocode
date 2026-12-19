import { Card } from "@kilocode/kilo-ui/card"
import { Icon } from "@kilocode/kilo-ui/icon"
import type { Component, JSX } from "solid-js"

type Props = {
  variant?: "info" | "error"
  style?: JSX.CSSProperties
  children: JSX.Element
}

export const SettingsNotice: Component<Props> = (props) => {
  const variant = () => props.variant ?? "info"
  return (
    <Card variant={variant()} role={variant() === "error" ? "alert" : "status"} style={props.style}>
      <div class="settings-notice" data-variant={variant()}>
        <Icon name={variant() === "error" ? "warning" : "info"} size="small" />
        <div class="settings-notice-message">{props.children}</div>
      </div>
    </Card>
  )
}

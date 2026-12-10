import { Icon } from "@kilocode/kilo-ui/icon"
import { useLanguage } from "../src/context/language"
import { formatRelativeDate } from "../src/utils/date"
import type { MentionResult } from "./worktree-mention"

export function WorktreeMentionRow(props: { item: MentionResult }) {
  const { t } = useLanguage()
  const item = props.item
  if (item.type === "session")
    return (
      <>
        <Icon name="history" class="file-mention-icon" />
        <span class="file-mention-name">{item.session.title}</span>
        <span class="file-mention-dir">
          {item.session.worktreeName ?? formatRelativeDate(new Date(item.session.updated).toISOString())}
        </span>
      </>
    )
  if (item.type === "worktrees")
    return (
      <>
        <Icon name="branch" class="file-mention-icon" />
        <span class="file-mention-name">{t("prompt.worktrees.title")}</span>
        <span class="file-mention-dir">{t("prompt.worktrees.search")}</span>
      </>
    )
  if (item.type !== "model" && item.type !== "past-chats") return null
  return (
    <>
      <Icon name={item.type === "model" ? "models" : "history"} class="file-mention-icon" />
      <span class="file-mention-name">{item.label}</span>
      <span class="file-mention-dir">{item.description}</span>
    </>
  )
}

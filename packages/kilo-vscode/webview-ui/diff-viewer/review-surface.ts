import { useLanguage } from "../src/context/language"
import { createDiffCommentForms } from "../agent-manager/pr/diff-comment-forms"
import { createReviewView, type ReviewViewProps } from "./review-controller"
import { notice, reviewSendAllKeybind } from "./review-setup"
import type { WorktreeFileDiff } from "../src/types/messages/agent-manager"
import type { PRDiffSnapshot, PRTarget } from "../../src/shared/pr-comment-actions"

interface SurfaceProps extends ReviewViewProps {
  notice?: string
  sessionId?: string
  prTarget?: PRTarget
  prSnapshot?: PRDiffSnapshot
}

/** Shared wiring for the inline and full-screen diff review surfaces. */
export function createReviewSurface(
  props: SurfaceProps,
  root: () => HTMLDivElement | undefined,
  diffs: () => WorktreeFileDiff[] = () => props.diffs,
) {
  const { t } = useLanguage()
  const forms = createDiffCommentForms({
    target: () => props.prTarget,
    snapshot: () => props.prSnapshot,
    canPublish: () => props.canPublish !== false,
    diffs,
    hold: props.source.hold,
    worktree: () => props.worktreeId ?? props.sessionId ?? "diff",
  })
  const view = createReviewView(props, root, diffs, forms)
  return {
    t,
    noticeText: () => notice(t, props.notice),
    sendAllKeybind: () => reviewSendAllKeybind(t),
    ...view,
  }
}

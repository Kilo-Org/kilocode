import type { BrowserState } from "../services/browser-automation"

/**
 * A browser update may select the browser panel only for an explicit
 * navigation in the shown project. Console messages, stream updates and the
 * replay after the panel mounts must not: the user may have selected the
 * terminal in the meantime.
 */
export function shouldReveal(
  state: Pick<BrowserState, "projectId">,
  reveal: boolean,
  projectId: string | undefined,
): boolean {
  return reveal && !!state.projectId && state.projectId === projectId
}

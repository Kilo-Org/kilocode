export interface WorktreeBase {
  /** Bare creation branch, optionally qualified by its recorded remote. */
  parentBranch: string
  remote?: string
  /** Explicit comparison ref; clearing it restores the creation base. */
  diffBase?: string
}

export function remoteRef(wt: WorktreeBase): string {
  return wt.remote ? `${wt.remote}/${wt.parentBranch}` : wt.parentBranch
}

export function comparisonBase(wt: WorktreeBase): string {
  return wt.diffBase ?? remoteRef(wt)
}

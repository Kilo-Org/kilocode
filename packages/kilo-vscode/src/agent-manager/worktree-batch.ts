/**
 * Reads that one multi-worktree creation request performs once and shares between its worktrees.
 *
 * A batch is created for a single request and discarded with it, so a Git configuration change,
 * a new remote or a moved default branch is observed by the next request. Nothing here is shared
 * between requests or kept after one finishes.
 */
export class WorktreeCreationBatch {
  private readonly reads = new Map<string, Promise<unknown>>()

  /** Run `read` once per batch. A failed read is forgotten so the next worktree retries it. */
  once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.reads.get(key)
    if (known) return known as Promise<T>
    const pending = read().catch((error: unknown) => {
      this.reads.delete(key)
      throw error
    })
    this.reads.set(key, pending)
    return pending
  }
}

/**
 * `checkout.workers` for the creation request, or `undefined` when the read failed. Kilo injects
 * four parallel checkout workers for the creation when the repository does not configure a count.
 */
export function checkoutWorkers(
  batch: WorktreeCreationBatch,
  git: { getConfig(name: string): Promise<{ value: string | null }> },
  log: (msg: string) => void,
): Promise<string | null | undefined> {
  return batch
    .once("checkout-workers", async () => (await git.getConfig("checkout.workers")).value)
    .catch((error: unknown) => {
      log(`Failed to inspect checkout worker configuration: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    })
}

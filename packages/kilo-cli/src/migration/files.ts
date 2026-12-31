/** Limit open files on large profiles without changing manifest or session order. */
export async function mapFiles<A, B>(items: readonly A[], read: (item: A) => Promise<B>) {
  const results: B[] = []
  for (let start = 0; start < items.length; start += 32) {
    results.push(...await Promise.all(items.slice(start, start + 32).map(read)))
  }
  return results
}

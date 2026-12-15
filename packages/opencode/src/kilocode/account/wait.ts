export async function waitForAccount<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const waiting = Promise.withResolvers<T>()
  const abort = () => waiting.reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  void result.then(waiting.resolve, waiting.reject)
  try {
    return await waiting.promise
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

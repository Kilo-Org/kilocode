/** Reject with the signal's reason when it aborts, without waiting for the source promise to settle. */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  const { promise: result, resolve, reject } = Promise.withResolvers<T>()
  const abort = () => reject(signal.reason)
  signal.addEventListener("abort", abort, { once: true })
  promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
  return result
}

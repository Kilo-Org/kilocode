import { Effect } from "effect"

// Tool effects run through the Effect bridge on a detached fiber, so nothing
// connects them to the message's AbortSignal. A tool blocked on an
// abort-unaware wait (e.g. Permission.ask awaiting a Deferred) would survive
// a message abort forever, leaking the pending permission request and any
// resource held across the wait (e.g. the edit tool's per-file lock).
// Racing the tool effect against its AbortSignal interrupts the losing
// fiber, which runs the existing finalizers: Permission.ask's ensuring
// removes the pending request and withPermits releases the file lock.

// A single sentinel instance so the catch below can tell our abort failure
// apart from a genuine tool error (including a tool's own AbortError).
const ABORTED = new DOMException("Aborted", "AbortError")
const aborted = () => ABORTED

const onAbort = (signal: AbortSignal) =>
  Effect.callback<never, DOMException>((resume) => {
    if (signal.aborted) return resume(Effect.fail(aborted()))
    const fail = () => resume(Effect.fail(aborted()))
    signal.addEventListener("abort", fail, { once: true })
    return Effect.sync(() => signal.removeEventListener("abort", fail))
  })

export function run<A, E, R>(
  promise: (effect: Effect.Effect<A, E | DOMException, R>) => Promise<A>,
  signal: AbortSignal | undefined,
  effect: Effect.Effect<A, E, R>,
): Promise<A> {
  if (!signal) return promise(effect)
  // Never start a tool whose message was already aborted.
  const raced = signal.aborted ? Effect.fail(aborted()) : Effect.raceFirst(effect, onAbort(signal))
  return promise(raced).catch((err: unknown) => {
    // Only our own abort failure is converted: a genuine tool error or
    // defect that lands around the abort must still surface to the caller.
    // For the abort itself, keep the promise pending (the pre-existing
    // observable behavior for aborted tools): the processor marks aborted
    // tool parts after its 250ms cleanup timeout and abandons this promise
    // rather than awaiting settlement, so rejecting would surface into a
    // stream that has already been aborted. The fiber itself has been
    // interrupted, so no permission request or lock leaks.
    if (err === ABORTED) return new Promise<A>(() => {})
    throw err
  })
}

export * as ToolAbort from "./tool-abort"

/**
 * The stand-ins handed to a request in place of a machine its session may not
 * reach, and what to throw when one is read. Kept apart from the rest of the
 * access code, which needs a request, so the template's `read` can ask without
 * loading any of it.
 */
const closed = new WeakMap<object, () => Error>()

export function markClosed(standIn: object, refusal: () => Error): void {
  closed.set(standIn, refusal)
}

/** Whether a value is one of those stand-ins. */
export function isClosed(value: unknown): boolean {
  return typeof value === 'object' && value !== null && closed.has(value)
}

/** Throws the refusal for a stand-in, and does nothing for anything else. */
export function refuseIfClosed(value: unknown): void {
  if (typeof value !== 'object' || value === null) return
  const refusal = closed.get(value)
  if (refusal) throw refusal()
}

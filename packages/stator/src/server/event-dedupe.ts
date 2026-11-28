/**
 * In-process replay cache for `/__events` idempotency keys. A retried POST
 * whose first attempt committed (but whose response was lost on the wire)
 * must not re-apply — keyed-list patches are positional and not idempotent —
 * so the exact response body and its status are cached per (session,
 * eventId) and replayed verbatim on a duplicate. The status matters for a
 * refusal: a lost 422 must not come back as a 200 that carries a `refusal`.
 *
 * Module-level and in-process, like the SSE connection registry and timers:
 * single-replica is a stated constraint, and the cache carries the same
 * non-durable contract (a restart forgets it — the retry window is seconds,
 * and the cost of a lost entry is one duplicate apply).
 */

/** Ample for the retry window (client retries at ~0.3s/1s); bounds memory. */
const MAX_PER_SESSION = 32
const SESSION_IDLE_MS = 30 * 60_000

/** A recorded `/__events` response. */
export interface RecordedResponse {
  body: string
  status: number
}

interface SessionCache {
  /** eventId → serialized response, insertion-ordered for eviction. */
  byId: Map<string, RecordedResponse>
  lastTouched: number
}

const sessions = new Map<string, SessionCache>()

export function replayFor(sessionId: string, eventId: string): RecordedResponse | undefined {
  const cache = sessions.get(sessionId)
  if (!cache) return undefined
  cache.lastTouched = Date.now()
  return cache.byId.get(eventId)
}

/** Record the response sent for an event. `status` defaults to 200, the
 *  status of every response that carries no refusal. */
export function record(sessionId: string, eventId: string, body: string, status = 200): void {
  let cache = sessions.get(sessionId)
  if (!cache) {
    sweepIdle()
    cache = { byId: new Map(), lastTouched: 0 }
    sessions.set(sessionId, cache)
  }
  cache.lastTouched = Date.now()
  cache.byId.set(eventId, { body, status })
  if (cache.byId.size > MAX_PER_SESSION) {
    const oldest = cache.byId.keys().next().value
    if (oldest !== undefined) cache.byId.delete(oldest)
  }
}

function sweepIdle(): void {
  const cutoff = Date.now() - SESSION_IDLE_MS
  for (const [id, cache] of sessions) {
    if (cache.lastTouched < cutoff) sessions.delete(id)
  }
}

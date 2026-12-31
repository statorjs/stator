import { withSessionLock } from './session-lock.ts'
import { closeSessionConnections } from './sse.ts'
import type { Store } from './store.ts'

/**
 * End a session from outside it, which a flow does with `endSession(…)`. Delete
 * the session and everything this process holds for it: its machines' state
 * and its claims are deleted, and its live pages are disconnected. The
 * browser keeps its cookie, which now names nothing, so its next request is
 * an anonymous visitor's.
 * Taken under the
 * session's lock, so a dispatch in flight finishes and persists first and
 * cannot write the session back after it is gone. For that reason this must
 * not be called while holding the same session's lock.
 */
export async function revokeSession(
  store: { persistence: Pick<Store, 'deleteSession'> },
  sessionId: string,
): Promise<void> {
  await withSessionLock(sessionId, async () => {
    await store.persistence.deleteSession(sessionId)
  })
  closeSessionConnections(sessionId)
}

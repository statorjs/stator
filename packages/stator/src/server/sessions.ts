import { withSessionLock } from './session-lock.ts'
import { closeSessionConnections } from './sse.ts'
import type { Store } from './store.ts'

/** Acting on a session other than the one making the request. */
export interface Sessions {
  /**
   * End a session by its id, from the server. Everything stored for it is
   * deleted: its machines' state and its claims. Its live pages are
   * disconnected, and a timer or effect of its machines that settles later
   * is dropped. The browser keeps its
   * cookie, which now names a session with nothing behind it, so its next
   * request is an anonymous visitor's.
   *
   * For ending a session from outside it: a "sign out everywhere" button, an
   * account that was disabled, a credential that leaked. A session ends
   * itself with `clearSession`, which also gives the browser a new cookie.
   *
   * A request already being handled for the session finishes with the claims
   * it started with. An id nothing is stored for is not an error.
   *
   * This process's connections only.
   */
  revoke(sessionId: string): Promise<void>
}

/**
 * Delete a session and everything this process holds for it. Taken under the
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

import { announceSessionEnded, beforeSessionEnds } from './flows.ts'
import type { MachineStore } from './machine-store.ts'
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

/**
 * Expire a session whose time has come: delete what is stored for it,
 * disconnect its live pages, and announce that it ended. Its due time is read
 * again under the session's lock, so a session that was extended meanwhile is
 * left alone. Answers whether it was expired.
 */
export async function expireSession(store: MachineStore, sessionId: string): Promise<boolean> {
  let was: Awaited<ReturnType<typeof beforeSessionEnds>> | undefined
  await withSessionLock(sessionId, async () => {
    const due = await store.persistence.expiresAt(sessionId)
    if (due !== null && due > Date.now()) return
    if (due !== null) was = await beforeSessionEnds(store, sessionId)
    // Deleted even when nothing is stored for it, so that a store which
    // still lists it as due stops.
    await store.persistence.deleteSession(sessionId)
  })
  if (!was) return false
  closeSessionConnections(sessionId)
  await announceSessionEnded(store, was, 'expired')
  return true
}

/**
 * Expire the session if its time has come and the timer has not reached it:
 * in the moment between a session falling due and the timer's pass, and
 * after a start, until the sessions that fell due while the server was not
 * running are gone. Asked wherever a request takes a session up. It reads
 * nothing unless some session may be due, so it costs a request nothing the
 * rest of the time. It takes the session's lock, so it must not be asked
 * while that lock is held.
 */
export async function expireIfDue(store: MachineStore, sessionId: string): Promise<boolean> {
  if (!store.persistence.anyDue()) return false
  const due = await store.persistence.expiresAt(sessionId)
  if (due === null || due > Date.now()) return false
  return expireSession(store, sessionId)
}

/**
 * Expire the sessions that fell due while the server was not running, each
 * said to have ended as it would have been, and go on from there.
 */
export function resumeExpiry(store: MachineStore): Promise<void> {
  return store.persistence.resume()
}

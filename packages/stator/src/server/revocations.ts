import { randomUUID } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { ClaimValue, SessionEnd, SessionRef } from '../engine/flow.ts'
import { announceSessionEnded, beforeSessionEnds, SESSION_REF_KEY } from './flows.ts'
import { logSid, scopedLogger } from './logger.ts'
import type { MachineStore } from './machine-store.ts'
import { CLAIMS_KEY, CLAIMS_WRITTEN_KEY } from './session.ts'
import { revokeSession } from './sessions.ts'
import { liveSessionIds } from './sse.ts'

const log = scopedLogger('sessions')

/** The name the sessions still to be ended are saved under, beside the
 *  shared machines. */
const SAVED_AS = '__revocations'

/** How many stored sessions are looked at before the search lets the rest of
 *  the server's work through. */
const BATCH = 200
const PAUSE_MS = 5
/** The longest the search waits between batches, however busy the server
 *  is. It is what makes the search sure to finish. */
const LONGEST_PAUSE_MS = 250
/** A turn of the event loop that takes longer than this on average means
 *  requests are waiting, and the search gives way. */
const BUSY_MS = 20

/** How long to wait before the next batch: twice as long as last time while
 *  the server is busy, up to the longest, and the shortest once it is not. */
export function nextPause(lastMs: number, loopDelayMs: number): number {
  return loopDelayMs > BUSY_MS ? Math.min(lastMs * 2, LONGEST_PAUSE_MS) : PAUSE_MS
}

/**
 * Sessions that a flow ended and that have not all been found yet. A session
 * one of these names cannot be used, whether or not the search has reached
 * it: every use of a session asks here first.
 */
interface Revocation {
  id: string
  /** When the flow ended them. A match on claims covers the claims written
   *  up to then, so signing in again is not undone by it. */
  at: number
  flow: string
  session?: SessionRef
  where?: Readonly<Record<string, ClaimValue>>
}

interface Pending {
  list: Revocation[]
  /** Read from what was saved, once. */
  loaded?: Promise<void>
  searches: Set<Promise<void>>
}

const pendingOf = new WeakMap<MachineStore, Pending>()

function pending(store: MachineStore): Pending {
  let state = pendingOf.get(store)
  if (!state) {
    state = { list: [], searches: new Set() }
    pendingOf.set(store, state)
  }
  return state
}

const save = (store: MachineStore, state: Pending): Promise<void> =>
  state.list.length === 0
    ? store.sharedStore.deleteAppMachine(SAVED_AS)
    : store.sharedStore.saveAppMachine(SAVED_AS, state.list)

/** A revocation with no search to finish it is kept for as long as a session
 *  that is never used can last, and then names nothing that is left. */
const outlived = (store: MachineStore, revocation: Revocation, now: number): boolean =>
  now > revocation.at + store.sessionTtlSeconds * 1000

/**
 * Take up the sessions that were still to be ended when the server last
 * stopped, and go on looking for them.
 */
export function resumeRevocations(store: MachineStore): Promise<void> {
  const state = pending(store)
  state.loaded ??= (async () => {
    let saved: unknown
    try {
      saved = await store.sharedStore.loadAppMachine(SAVED_AS)
    } catch (err) {
      log.error({ err: String(err) }, 'the sessions still to be ended could not be read')
      return
    }
    if (!Array.isArray(saved)) return
    const now = Date.now()
    for (const revocation of saved as Revocation[]) {
      if (outlived(store, revocation, now)) continue
      state.list.push(revocation)
      search(store, state, revocation)
    }
  })()
  return state.loaded
}

/** End the sessions a flow named. They cannot be used from here on, and are
 *  found and deleted in the background. */
export async function revoke(store: MachineStore, flow: string, ending: SessionEnd): Promise<void> {
  const state = pending(store)
  await resumeRevocations(store)
  const revocation: Revocation = {
    id: randomUUID(),
    at: Date.now(),
    flow,
    ...(ending.session !== undefined ? { session: ending.session } : {}),
    ...(ending.where ? { where: ending.where } : {}),
  }
  state.list.push(revocation)
  await save(store, state)
  search(store, state, revocation)
}

/** Whether what is stored for a session is named by a revocation. */
async function named(
  store: MachineStore,
  sessionId: string,
  revocations: readonly Revocation[],
): Promise<boolean> {
  let ref: unknown
  let claims: unknown
  let written: unknown
  for (const revocation of revocations) {
    if (revocation.session !== undefined) {
      ref ??= (await store.persistence.get(sessionId, SESSION_REF_KEY)) ?? false
      if (ref === revocation.session) return true
      continue
    }
    if (!revocation.where) continue
    claims ??= (await store.persistence.get(sessionId, CLAIMS_KEY)) ?? false
    if (typeof claims !== 'object' || claims === null) continue
    const held = claims as Record<string, unknown>
    const matches = Object.entries(revocation.where).every(
      ([field, value]) => Object.hasOwn(held, field) && held[field] === value,
    )
    if (!matches) continue
    written ??= (await store.persistence.get(sessionId, CLAIMS_WRITTEN_KEY)) ?? false
    // Claims with no time on them were written before times were kept.
    if (typeof written !== 'number' || written <= revocation.at) return true
  }
  return false
}

/** Whether any session is still to be ended. Answered without waiting, for
 *  work that asks once per live page. */
export function anyRevocations(store: MachineStore): boolean {
  return (pendingOf.get(store)?.list.length ?? 0) > 0
}

/**
 * Whether a flow has ended the session and it has not been found yet. It
 * deletes nothing and takes no lock, so it can be asked by work that holds
 * the session's lock.
 */
export async function isRevoked(store: MachineStore, sessionId: string): Promise<boolean> {
  const state = pending(store)
  if (!state.loaded) await resumeRevocations(store)
  if (state.list.length === 0) return false
  const now = Date.now()
  return named(
    store,
    sessionId,
    state.list.filter((revocation) => !outlived(store, revocation, now)),
  )
}

/**
 * End the session if a flow has ended it and it has not been found yet.
 * Asked wherever a session is about to be used. It takes the session's lock
 * to delete it, so it must not be asked while that lock is held.
 */
export async function endIfRevoked(store: MachineStore, sessionId: string): Promise<boolean> {
  const state = pending(store)
  if (!state.loaded) await resumeRevocations(store)
  if (state.list.length === 0) return false
  const now = Date.now()
  const kept = state.list.filter((revocation) => !outlived(store, revocation, now))
  if (kept.length !== state.list.length) {
    state.list = kept
    await save(store, state)
    if (kept.length === 0) return false
  }
  if (!(await named(store, sessionId, state.list))) return false
  const was = await beforeSessionEnds(store, sessionId)
  await revokeSession(store, sessionId)
  log.debug({ sid: logSid(sessionId) }, 'a session a flow ended was deleted')
  await announceSessionEnded(store, was, 'ended')
  return true
}

/** Look for the sessions one revocation names: first those with a live page,
 *  then every stored session, a batch at a time. */
function search(store: MachineStore, state: Pending, revocation: Revocation): void {
  const only = [revocation]
  const one = async (sessionId: string): Promise<boolean> => {
    if (!state.list.includes(revocation)) return false
    if (!(await named(store, sessionId, only))) return false
    return endIfRevoked(store, sessionId)
  }
  const run = (async () => {
    let ended = 0
    const seen = new Set<string>()
    for (const sessionId of liveSessionIds()) {
      seen.add(sessionId)
      if (await one(sessionId)) ended += 1
    }
    const done = () => revocation.session !== undefined && ended > 0
    if (!store.persistence.sessionIds) {
      // The store cannot say which sessions it holds. Each is still refused
      // when it is next used, for as long as one could have lasted.
      log.debug({ flow: revocation.flow, ended }, 'a flow ended sessions that have a live page')
      if (done()) await drop(store, state, revocation)
      return
    }
    if (!done()) {
      const delay = monitorEventLoopDelay({ resolution: 10 })
      delay.enable()
      try {
        let looked = 0
        let pause = PAUSE_MS
        for await (const sessionId of store.persistence.sessionIds()) {
          if (done()) break
          looked += 1
          if (looked % BATCH === 0) {
            pause = nextPause(pause, delay.mean / 1e6)
            delay.reset()
            await new Promise((next) => setTimeout(next, pause))
          }
          if (seen.has(sessionId)) continue
          if (await one(sessionId)) ended += 1
        }
      } finally {
        delay.disable()
      }
    }
    await drop(store, state, revocation)
    log.debug({ flow: revocation.flow, ended }, 'a flow ended sessions')
  })().catch((err) => {
    // The revocation stays, so the sessions it names are still refused.
    log.error({ flow: revocation.flow, err: String(err) }, 'the search for sessions to end failed')
  })
  state.searches.add(run)
  void run.finally(() => state.searches.delete(run))
}

async function drop(store: MachineStore, state: Pending, revocation: Revocation): Promise<void> {
  state.list = state.list.filter((kept) => kept !== revocation)
  await save(store, state)
}

/** Every search under way has finished: for a test, and for a server that is
 *  closing. */
export async function revocationsSettled(store: MachineStore): Promise<void> {
  const state = pendingOf.get(store)
  while (state && state.searches.size > 0) await Promise.all([...state.searches])
}

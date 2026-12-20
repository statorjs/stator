import type { AnyMachineDef } from './define-machine.ts'
import { scheduleSessionEffects } from './effects.ts'
import type { MachineStore } from './machine-store.ts'
import { withSessionLock } from './session-lock.ts'
import type { SessionRuntime } from './session-runtime.ts'

/**
 * Load the machines a read (a page GET, a data route GET) renders from.
 *
 * A read is not always read-only. A session machine the store holds nothing
 * usable for starts fresh, and one that starts into a state with an entry
 * effect or an `after` timer has to be saved, or the next request would start
 * it again. That save is a store write like a dispatch's, so the read that
 * found nothing and the write that follows are one step under the session
 * lock: a dispatch on the same session runs wholly before it (and the read
 * hydrates what it committed, with nothing left to save) or wholly after it
 * (and hydrates what was saved here).
 *
 * The lock is released before anything is rendered. A render can wait on a
 * `defer` for as long as its I/O takes, and holding the lock across it would
 * queue every event of the session behind a slow page. What the render reads
 * is this runtime's own actors, which no other request can reach.
 *
 * Entry effects are scheduled before the lock is released, so no request can
 * hydrate the saved pending marker and find its effect not yet in flight.
 *
 * A route that reads no session machine has nothing to hydrate. It takes no
 * lock, since every anonymous caller would queue behind one shared id, and it
 * reaches no store.
 */
export async function hydrateForRead(
  runtime: SessionRuntime,
  store: MachineStore,
  machines: ReadonlyArray<AnyMachineDef>,
): Promise<void> {
  if (!machines.some((def) => def.lifecycle === 'session')) {
    await runtime.loadGraph(machines)
    return
  }
  const { sessionId } = runtime
  await withSessionLock(sessionId, async () => {
    await runtime.loadGraph(machines)
    const fresh = runtime.entryFiredMachines()
    if (fresh.size === 0) return
    await runtime.persistTouched(fresh)
    scheduleSessionEffects(runtime, store, sessionId)
  })
}

/**
 * Where shared machines' state is saved. It sits beside the session `Store`
 * and is kept apart from it: a shared machine's state is one snapshot under
 * one name, it has no time to live, and it belongs to no session.
 *
 * A machine opts in with `persist: true`. One that should start fresh when
 * the server does, such as a cache, leaves it out.
 *
 * One writer is assumed. Two processes saving the same machine will drift.
 */
export interface SharedStore {
  load(name: string): Promise<unknown | null>
  save(name: string, snapshot: unknown): Promise<void>
  /** Forget a machine's saved snapshot: an instance that reached a final
   *  state. Deleting one that is not saved is not an error. */
  delete(name: string): Promise<void>
}

/** Process-memory implementation — same restart-wipe semantics as no
 *  persistence at all; exists so the interface is uniform and tests are
 *  trivial. */
export class InMemorySharedStore implements SharedStore {
  private data = new Map<string, unknown>()

  async load(name: string): Promise<unknown | null> {
    return this.data.has(name) ? this.data.get(name)! : null
  }

  async save(name: string, snapshot: unknown): Promise<void> {
    // Clone through JSON so callers can't mutate stored state by reference —
    // and so anything non-serializable fails here, not in a Redis swap later.
    this.data.set(name, JSON.parse(JSON.stringify(snapshot)))
  }

  async delete(name: string): Promise<void> {
    this.data.delete(name)
  }
}

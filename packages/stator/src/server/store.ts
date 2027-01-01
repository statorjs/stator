/**
 * Persistence boundary for session-scoped machine state. Stored values are
 * XState v5 *persisted snapshots* — serializable blobs containing the state
 * name plus context, recoverable via `createActor(machine, { snapshot })`.
 *
 * The framework treats stored values as opaque JSON. Shared-lifecycle machine
 * state is held in process (not persisted by this layer).
 *
 * ## TTL semantics — per-session, not per-entry
 *
 * `ttlSeconds` on `set` refreshes the **whole session's** expiry, not just
 * the entry being written. If CartMachine is stored at T+0 and CheckoutMachine
 * is stored at T+6h (both with ttlSeconds=86400), both expire at T+30h, not
 * T+24h and T+30h respectively. Adapters MUST honor this — the session is
 * the TTL unit, machines within a session are not independent.
 *
 * Rationale: a user actively interacting with one machine (checkout) is also
 * an active session for their other machines (cart) by definition. Splitting
 * TTL per-machine would drop carts under users mid-checkout. Sessions
 * expire as a whole when fully idle.
 */
export interface Store {
  get(sessionId: string, machineName: string): Promise<unknown | null>
  set(
    sessionId: string,
    machineName: string,
    snapshot: unknown,
    opts?: { ttlSeconds?: number },
  ): Promise<void>
  has(sessionId: string, machineName: string): Promise<boolean>
  deleteSession(sessionId: string): Promise<void>
  /** Move everything stored for one session id to another. A session is
   *  moved to a new id when it gains claims and when a route rotates it. */
  renameSession(oldSessionId: string, newSessionId: string): Promise<void>
  /** When the session is due to expire, in epoch ms: `ttlSeconds` on from
   *  the last `set` that gave one. `Infinity` for a session held with no
   *  expiry, and null when the store holds nothing for it. */
  expiresAt(sessionId: string): Promise<number | null>
  /** The id of every session the store holds data for, a few at a time: a
   *  large store is walked and never held in memory whole. An id may be
   *  given twice, and one that ends meanwhile may still be given. It is how
   *  the framework finds the sessions a flow ended. */
  sessionIds(): AsyncIterable<string>
  /**
   * The sessions due to expire at or before a time, soonest first, and no
   * more than `limit` of them. Asked with `Infinity` and a limit of one, it
   * answers which session is due next and when.
   *
   * The store keeps its sessions in the order they fall due, so that this
   * reads the front of that order and never looks at every session. The
   * order is by due time, whatever life each session was given: a `set` may
   * give one session a shorter life than another. Most sessions are given
   * the same life, and then a session that is extended is due after all the
   * others, so a store may keep the order cheaply for that case as long as
   * it is still right for the other. Redis keeps it in a sorted set.
   *
   * A session that is due is still held, and still read. The framework
   * deletes it, with `deleteSession`, once it has said the session ended.
   * A store may drop a session on its own a long while after it was due,
   * `STORE_GRACE_SECONDS`, in case nothing ever came to delete it.
   */
  sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>>
}

/** How long past its due time a store keeps a session before dropping it on
 *  its own: long enough for a server that was stopped to start again and
 *  expire the session itself, saying that it ended. */
export const STORE_GRACE_SECONDS = 24 * 60 * 60
const GRACE_MS = STORE_GRACE_SECONDS * 1000

/** How often a write looks for sessions nothing came to delete. */
const SWEEP_INTERVAL_MS = 60_000

/**
 * In-memory implementation. Sessions are kept in the order they fall due. A
 * session that is due is held until it is deleted, which the framework does
 * when it expires the session. One that nothing came to delete is dropped a
 * day after it was due, by a read of it or by a sweep that a write runs at
 * most once a minute. The sweep rides on writes and needs no timer: a store
 * with no traffic is not growing.
 */
export class InMemoryStore implements Store {
  private data = new Map<string, Map<string, unknown>>()
  /**
   * When each session is due, in epoch ms, soonest first. A session that is
   * extended is deleted and set again, which puts it last, and last is where
   * it belongs while every session is given the same life. A due time that
   * is not the latest, as one written with a shorter life is, is put in its
   * place by one sort before the order is next read.
   */
  private dueAt = new Map<string, number>()
  private latest = Number.NEGATIVE_INFINITY
  private inOrder = true
  private sweepDueAt = Date.now() + SWEEP_INTERVAL_MS

  /** How many sessions hold data. */
  get size(): number {
    return this.data.size
  }

  async *sessionIds(): AsyncIterable<string> {
    // The ids as they are now: sessions come and go while they are walked.
    for (const sid of [...this.data.keys()]) {
      if (this.data.has(sid) && !this.isDropped(sid)) yield sid
    }
  }

  async sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>> {
    if (!this.inOrder) {
      this.dueAt = new Map([...this.dueAt].sort((a, b) => a[1] - b[1]))
      this.inOrder = true
    }
    const due: Array<{ id: string; dueAt: number }> = []
    for (const [id, dueAt] of this.dueAt) {
      if (dueAt > at || due.length >= limit) break
      due.push({ id, dueAt })
    }
    return due
  }

  private noteDue(sid: string, at: number): void {
    // Deleted first, so that it is set at the end.
    this.dueAt.delete(sid)
    if (at < this.latest) this.inOrder = false
    else this.latest = at
    this.dueAt.set(sid, at)
  }

  private sweep(now: number): void {
    if (now < this.sweepDueAt) return
    this.sweepDueAt = now + SWEEP_INTERVAL_MS
    for (const [sid, at] of this.dueAt) {
      if (at + GRACE_MS <= now) this.dropSession(sid)
    }
  }

  /** Whether the session was due so long ago that nothing is coming for it. */
  private isDropped(sid: string): boolean {
    const at = this.dueAt.get(sid)
    return at !== undefined && at + GRACE_MS <= Date.now()
  }

  private dropSession(sid: string): void {
    this.data.delete(sid)
    this.dueAt.delete(sid)
  }

  async get(sid: string, name: string): Promise<unknown | null> {
    if (this.isDropped(sid)) {
      this.dropSession(sid)
      return null
    }
    return this.data.get(sid)?.get(name) ?? null
  }

  async set(
    sid: string,
    name: string,
    snapshot: unknown,
    opts?: { ttlSeconds?: number },
  ): Promise<void> {
    // A write to a session that was dropped starts it afresh.
    if (this.isDropped(sid)) this.dropSession(sid)
    this.sweep(Date.now())

    let session = this.data.get(sid)
    if (!session) {
      session = new Map()
      this.data.set(sid, session)
    }
    session.set(name, snapshot)

    // The whole session is due this long from now, not this entry alone.
    if (opts?.ttlSeconds) this.noteDue(sid, Date.now() + opts.ttlSeconds * 1000)
  }

  async has(sid: string, name: string): Promise<boolean> {
    if (this.isDropped(sid)) {
      this.dropSession(sid)
      return false
    }
    return this.data.get(sid)?.has(name) ?? false
  }

  async deleteSession(sid: string): Promise<void> {
    this.dropSession(sid)
  }

  async expiresAt(sid: string): Promise<number | null> {
    if (this.isDropped(sid)) {
      this.dropSession(sid)
      return null
    }
    if (!this.data.has(sid)) return null
    return this.dueAt.get(sid) ?? Number.POSITIVE_INFINITY
  }

  async renameSession(oldSid: string, newSid: string): Promise<void> {
    if (this.isDropped(oldSid)) {
      this.dropSession(oldSid)
      return
    }
    const session = this.data.get(oldSid)
    const due = this.dueAt.get(oldSid)
    this.dropSession(oldSid)
    if (session) this.data.set(newSid, session)
    if (due !== undefined) this.noteDue(newSid, due)
  }
}

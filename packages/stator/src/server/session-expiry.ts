import { scopedLogger } from './logger.ts'
import type { Store } from './store.ts'

const log = scopedLogger('sessions')

/** Sessions that fall due close together are expired in one pass. */
const SHORTEST_WAIT_MS = 250
/** The longest a timer is set for. A later due time is waited for in steps. */
const LONGEST_WAIT_MS = 2 ** 31 - 1
/** How long before a session that could not be expired is tried again. */
const RETRY_MS = 5000
/** How many due sessions are asked for at a time, and how long the rest of
 *  the server's work is let through between one lot and the next. */
const BATCH = 200
const PAUSE_MS = 5

/**
 * A session store as the framework uses it: the store an app configured,
 * with one timer set for when the next session is due.
 *
 * A store that dropped sessions on its own would do it without a word, at a
 * moment nothing can act on. So the framework expires sessions itself. The
 * store keeps them in the order they fall due and says which are due. This
 * waits for the next one, has each deleted, and has it said that it ended.
 *
 * Nothing is kept here for each session. Every write that extends a session
 * passes through, and a session that is extended is due later than any
 * other, so the timer only ever needs setting sooner when it is not set at
 * all.
 */
export class ExpiringStore implements Store {
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerAt = Number.POSITIVE_INFINITY
  private stopped = false
  private passing: Promise<void> | undefined
  /**
   * True while a session whose time has come may not have been expired yet:
   * from the start until the sessions that fell due while the server was not
   * running are gone, and through every pass after that.
   */
  catchingUp = false
  /** Asked to expire a session whose time has come. */
  onDue: ((sessionId: string) => Promise<void>) | undefined

  constructor(readonly inner: Store) {}

  get(sessionId: string, name: string): Promise<unknown | null> {
    return this.inner.get(sessionId, name)
  }

  has(sessionId: string, name: string): Promise<boolean> {
    return this.inner.has(sessionId, name)
  }

  async set(
    sessionId: string,
    name: string,
    snapshot: unknown,
    opts?: { ttlSeconds?: number },
  ): Promise<void> {
    await this.inner.set(sessionId, name, snapshot, opts)
    if (opts?.ttlSeconds) this.sooner(Date.now() + opts.ttlSeconds * 1000)
  }

  deleteSession(sessionId: string): Promise<void> {
    return this.inner.deleteSession(sessionId)
  }

  renameSession(from: string, to: string): Promise<void> {
    return this.inner.renameSession(from, to)
  }

  sessionIds(): AsyncIterable<string> {
    return this.inner.sessionIds()
  }

  expiresAt(sessionId: string): Promise<number | null> {
    return this.inner.expiresAt(sessionId)
  }

  sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>> {
    return this.inner.sessionsDue(at, limit)
  }

  /**
   * Expire what fell due while the server was not running, then go on
   * waiting for the next. Settles when the first pass has.
   */
  resume(): Promise<void> {
    this.catchingUp = true
    return this.run()
  }

  /**
   * Whether any session's time may have come and it not been expired yet. A
   * request asks before it uses its session, and reads when its own is due
   * only if so. The timer is set for the first session due, so before then
   * the answer is no and costs nothing.
   */
  anyDue(): boolean {
    return this.catchingUp || Date.now() >= this.timerAt
  }

  /** The sessions whose time had come have been expired: for a test. */
  async settled(): Promise<void> {
    while (this.passing) await this.passing
  }

  /** Stop expiring: for a store that is being replaced or shut down. */
  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Set the timer for `at` if that is sooner than it is set for. */
  private sooner(at: number): void {
    if (this.stopped || at >= this.timerAt) return
    if (this.timer) clearTimeout(this.timer)
    this.timerAt = at
    const wait = Math.min(Math.max(at - Date.now(), SHORTEST_WAIT_MS), LONGEST_WAIT_MS)
    this.timer = setTimeout(() => void this.run(), wait)
    // Waiting to expire a session is no reason to keep the process up.
    ;(this.timer as unknown as { unref?: () => void }).unref?.()
  }

  private run(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.timerAt = Number.POSITIVE_INFINITY
    this.catchingUp = true
    const passing = (this.passing ?? Promise.resolve())
      .then(() => this.pass())
      .catch((err) => {
        log.error({ err: String(err) }, 'the sessions that are due could not be read')
        this.sooner(Date.now() + RETRY_MS)
      })
      .finally(() => {
        if (this.passing === passing) this.passing = undefined
      })
    this.passing = passing
    return passing
  }

  /** Expire every session whose time has come, then wait for the next. */
  private async pass(): Promise<void> {
    // A session that could not be expired stays due. It is not asked after
    // again in this pass, and the pass ends when nothing else is due.
    const failed = new Set<string>()
    for (;;) {
      if (this.stopped) return
      const due = await this.inner.sessionsDue(Date.now(), BATCH + failed.size)
      const ready = due.filter((session) => !failed.has(session.id))
      if (ready.length === 0) break
      for (const { id } of ready) {
        if (this.stopped) return
        try {
          await this.onDue?.(id)
        } catch (err) {
          failed.add(id)
          log.error({ err: String(err) }, 'a session that was due could not be expired')
        }
      }
      // A full lot means there may be more, and the rest of the server's
      // work is let through before they are asked for.
      if (due.length >= BATCH) await new Promise((next) => setTimeout(next, PAUSE_MS))
    }
    if (failed.size > 0) return this.sooner(Date.now() + RETRY_MS)
    this.catchingUp = false
    const next = (await this.inner.sessionsDue(Number.POSITIVE_INFINITY, 1))[0]
    if (next) this.sooner(next.dueAt)
  }
}

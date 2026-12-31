import Redis, { type RedisOptions } from 'ioredis'
import type { SharedStore } from './shared-store.ts'
import { STORE_GRACE_SECONDS, type Store } from './store.ts'

/**
 * Redis-backed Store. One hash per session, machine names as fields:
 *
 *   stator:session:<sid>          (hash)
 *     CartMachine        → JSON snapshot
 *     CheckoutMachine    → JSON snapshot
 *
 * A session's life is per-session: every set that gives one makes the whole
 * hash due that long from now, so an active user never sees one machine's
 * state go while others stay.
 *
 * When each session is due is kept in a sorted set beside the hashes:
 *
 *   stator:session-due            (sorted set)
 *     <sid>              → the time it is due, in epoch ms
 *
 * The framework reads the front of that set to find what is due, deletes
 * each session it expires, and says that it ended. Redis's own expiry on the
 * hash is set a day later than that, for a session nothing came to delete.
 *
 * Works with Upstash, Fly Redis, hosted Redis Cloud, or any redis:// /
 * rediss:// URL — ioredis handles TLS automatically when the scheme is
 * rediss://. Pass the URL directly or a fully-formed RedisOptions object.
 */
/** A client that connects on its first command, so loading a config that
 *  builds a store (as `stator build` does) opens no socket. */
function connect(connection: string | RedisOptions): Redis {
  return typeof connection === 'string'
    ? new Redis(connection, { lazyConnect: true })
    : new Redis({ lazyConnect: true, ...connection })
}

async function disconnect(client: Redis): Promise<void> {
  // A client that never connected has nothing to tell the server.
  if (client.status === 'wait') client.disconnect()
  else await client.quit()
}

export class RedisStore implements Store {
  private client: Redis
  private keyPrefix: string

  constructor(connection: string | RedisOptions, keyPrefix = 'stator:session') {
    this.client = connect(connection)
    this.keyPrefix = keyPrefix
  }

  private key(sid: string): string {
    return `${this.keyPrefix}:${sid}`
  }

  /** The sorted set of session ids by when each is due. Its name is not a
   *  session's, so a walk of the sessions does not meet it. */
  private get dueKey(): string {
    return `${this.keyPrefix}-due`
  }

  async get(sid: string, name: string): Promise<unknown | null> {
    const raw = await this.client.hget(this.key(sid), name)
    if (raw === null) return null
    try {
      return JSON.parse(raw)
    } catch {
      // Corrupted entry — treat as missing rather than crash. Logged
      // upstream if the caller cares.
      return null
    }
  }

  async set(
    sid: string,
    name: string,
    snapshot: unknown,
    opts?: { ttlSeconds?: number },
  ): Promise<void> {
    const key = this.key(sid)
    const payload = JSON.stringify(snapshot)
    if (opts?.ttlSeconds) {
      // One round trip: the write, the time the whole session is now due,
      // and Redis's own expiry a day past that.
      await this.client
        .multi()
        .hset(key, name, payload)
        .expire(key, opts.ttlSeconds + STORE_GRACE_SECONDS)
        .zadd(this.dueKey, Date.now() + opts.ttlSeconds * 1000, sid)
        .exec()
    } else {
      await this.client.hset(key, name, payload)
    }
  }

  async has(sid: string, name: string): Promise<boolean> {
    return (await this.client.hexists(this.key(sid), name)) === 1
  }

  async deleteSession(sid: string): Promise<void> {
    await this.client.multi().del(this.key(sid)).zrem(this.dueKey, sid).exec()
  }

  async sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>> {
    const max = Number.isFinite(at) ? String(at) : '+inf'
    const found = await this.client.zrangebyscore(
      this.dueKey,
      '-inf',
      max,
      'WITHSCORES',
      'LIMIT',
      0,
      limit,
    )
    const due: Array<{ id: string; dueAt: number }> = []
    for (let i = 0; i < found.length; i += 2) {
      due.push({ id: found[i] as string, dueAt: Number(found[i + 1]) })
    }
    return due
  }

  async *sessionIds(): AsyncIterable<string> {
    const prefix = this.key('')
    let cursor = '0'
    do {
      const [next, keys] = await this.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 500)
      for (const key of keys) yield key.slice(prefix.length)
      cursor = next
    } while (cursor !== '0')
  }

  async expiresAt(sid: string): Promise<number | null> {
    const due = await this.client.zscore(this.dueKey, sid)
    if (due !== null) return Number(due)
    // A session with no due time was written before these were kept. Redis's
    // own expiry is all there is to go by: PTTL answers -2 for a missing key
    // and -1 for one with no expiry.
    const ms = await this.client.pttl(this.key(sid))
    if (ms === -2) return null
    return ms === -1 ? Number.POSITIVE_INFINITY : Date.now() + ms
  }

  async renameSession(oldSid: string, newSid: string): Promise<void> {
    // RENAME is atomic and carries the hash's TTL; it throws when the source
    // is missing (an empty session has nothing to move — fine).
    if ((await this.client.exists(this.key(oldSid))) !== 1) return
    const due = await this.client.zscore(this.dueKey, oldSid)
    const move = this.client.multi().rename(this.key(oldSid), this.key(newSid))
    if (due !== null) move.zadd(this.dueKey, due, newSid)
    await move.zrem(this.dueKey, oldSid).exec()
  }

  /** Close the connection. Call on graceful shutdown. */
  async close(): Promise<void> {
    await disconnect(this.client)
  }

  /** Underlying ioredis client, exposed for health checks / introspection. */
  get raw(): Redis {
    return this.client
  }
}

/**
 * Redis-backed SharedStore: one plain key per shared machine name, JSON snapshot,
 * NO TTL — app state is process-equivalent persistence (see app-store.ts).
 * Single-writer assumption; multi-replica coordination is out of scope.
 */
export class RedisSharedStore implements SharedStore {
  private client: Redis
  private keyPrefix: string

  constructor(connection: string | RedisOptions, keyPrefix = 'stator:app') {
    this.client = connect(connection)
    this.keyPrefix = keyPrefix
  }

  async loadAppMachine(name: string): Promise<unknown | null> {
    const raw = await this.client.get(`${this.keyPrefix}:${name}`)
    if (raw === null) return null
    try {
      return JSON.parse(raw)
    } catch {
      // Corrupted blob — treat as missing; the boot path logs and starts fresh.
      return null
    }
  }

  async saveAppMachine(name: string, snapshot: unknown): Promise<void> {
    await this.client.set(`${this.keyPrefix}:${name}`, JSON.stringify(snapshot))
  }

  async deleteAppMachine(name: string): Promise<void> {
    await this.client.del(`${this.keyPrefix}:${name}`)
  }

  /** Close the connection. Call on graceful shutdown. */
  async close(): Promise<void> {
    await disconnect(this.client)
  }
}

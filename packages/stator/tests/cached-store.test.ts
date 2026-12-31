import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CachedStore } from '../src/server/cached-store.ts'
import { InMemoryStore, type Store } from '../src/server/store.ts'

/**
 * Spy backing store: same surface as InMemoryStore but counts calls so
 * tests can assert "did the cache short-circuit?" or "did write-through
 * actually call the backing?".
 */
class SpyStore implements Store {
  getCalls = 0
  setCalls = 0
  hasCalls = 0
  deleteCalls = 0
  data = new Map<string, Map<string, unknown>>()

  async get(sid: string, name: string): Promise<unknown | null> {
    this.getCalls++
    return this.data.get(sid)?.get(name) ?? null
  }
  async set(sid: string, name: string, snapshot: unknown): Promise<void> {
    this.setCalls++
    let s = this.data.get(sid)
    if (!s) {
      s = new Map()
      this.data.set(sid, s)
    }
    s.set(name, snapshot)
  }
  async has(sid: string, name: string): Promise<boolean> {
    this.hasCalls++
    return this.data.get(sid)?.has(name) ?? false
  }
  async deleteSession(sid: string): Promise<void> {
    this.deleteCalls++
    this.data.delete(sid)
  }
  async renameSession(from: string, to: string): Promise<void> {
    const held = this.data.get(from)
    this.data.delete(from)
    if (held) this.data.set(to, held)
  }
  async *sessionIds(): AsyncIterable<string> {
    yield* this.data.keys()
  }
  async expiresAt(sid: string): Promise<number | null> {
    return this.data.has(sid) ? Number.POSITIVE_INFINITY : null
  }
  async sessionsDue(): Promise<Array<{ id: string; dueAt: number }>> {
    return []
  }

  resetCounters(): void {
    this.getCalls = 0
    this.setCalls = 0
    this.hasCalls = 0
    this.deleteCalls = 0
  }
}

describe('CachedStore', () => {
  it('serves repeated reads from memory after the first backing fetch', async () => {
    const spy = new SpyStore()
    await spy.set('s1', 'M', { x: 1 })
    spy.resetCounters()

    const cache = new CachedStore(spy)
    assert.deepStrictEqual(await cache.get('s1', 'M'), { x: 1 })
    assert.deepStrictEqual(await cache.get('s1', 'M'), { x: 1 })
    assert.deepStrictEqual(await cache.get('s1', 'M'), { x: 1 })

    assert.equal(spy.getCalls, 1)
  })

  it('writes through to backing and primes the cache for subsequent reads', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy)

    await cache.set('s1', 'M', { x: 1 })

    // Backing got the write.
    assert.equal(spy.setCalls, 1)
    assert.deepStrictEqual(spy.data.get('s1')?.get('M'), { x: 1 })

    // Subsequent read is a cache hit — backing not consulted.
    spy.resetCounters()
    assert.deepStrictEqual(await cache.get('s1', 'M'), { x: 1 })
    assert.equal(spy.getCalls, 0)
  })

  it('deleteSession invalidates cache + forwards to backing', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy)
    await cache.set('s1', 'M', { x: 1 })
    await cache.set('s1', 'N', { y: 2 })
    await cache.set('s2', 'M', { z: 3 })

    await cache.deleteSession('s1')

    assert.equal(spy.deleteCalls, 1)
    assert.equal(spy.data.has('s1'), false)

    // s1's cache entries are gone — reads fall through to (empty) backing.
    spy.resetCounters()
    assert.equal(await cache.get('s1', 'M'), null)
    assert.equal(spy.getCalls, 1)

    // s2 still cached — read is a memory hit.
    spy.resetCounters()
    assert.deepStrictEqual(await cache.get('s2', 'M'), { z: 3 })
    assert.equal(spy.getCalls, 0)
  })

  it('answers when sessions are due from the backing store, which keeps their order', async () => {
    const backing = new InMemoryStore()
    const cached = new CachedStore(backing)
    await cached.set('s1', 'M', {}, { ttlSeconds: 60 })
    await cached.set('s2', 'M', {}, { ttlSeconds: 120 })
    assert.equal(await cached.expiresAt('s1'), await backing.expiresAt('s1'))
    assert.deepEqual(
      await cached.sessionsDue(Number.POSITIVE_INFINITY, 1),
      await backing.sessionsDue(Number.POSITIVE_INFINITY, 1),
    )
  })

  it('evicts the oldest entry when maxEntries is exceeded', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy, { maxEntries: 2 })

    await cache.set('s1', 'A', 1)
    await cache.set('s1', 'B', 2)
    await cache.set('s1', 'C', 3) // → evicts A

    // Read the survivor first — reading the evicted entry would populate it
    // back into the cache and disturb the LRU state we're verifying.
    spy.resetCounters()
    await cache.get('s1', 'B')
    assert.equal(spy.getCalls, 0) // hit — B still resident

    spy.resetCounters()
    await cache.get('s1', 'A')
    assert.equal(spy.getCalls, 1) // miss — A was evicted
  })

  it('LRU: a read bumps an entry to most-recent, sparing it from eviction', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy, { maxEntries: 2 })

    await cache.set('s1', 'A', 1) // order: [A]
    await cache.set('s1', 'B', 2) // order: [A, B]
    await cache.get('s1', 'A') //    order: [B, A]   (A bumped)
    await cache.set('s1', 'C', 3) // → evicts B, order: [A, C]

    // Read the survivor (A) first.
    spy.resetCounters()
    await cache.get('s1', 'A')
    assert.equal(spy.getCalls, 0) // A survived because of the bump

    spy.resetCounters()
    await cache.get('s1', 'B')
    assert.equal(spy.getCalls, 1) // B was evicted
  })

  it('expires entries after the memory TTL', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy, { memoryTtlSeconds: 0.05 }) // 50ms

    await cache.set('s1', 'M', 'value')

    spy.resetCounters()
    await cache.get('s1', 'M')
    assert.equal(spy.getCalls, 0) // immediate read is a hit

    await new Promise((r) => setTimeout(r, 80))

    spy.resetCounters()
    await cache.get('s1', 'M')
    assert.equal(spy.getCalls, 1) // post-TTL read is a miss
  })

  it('caps memory TTL at the per-set backing TTL when smaller', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy, { memoryTtlSeconds: 3600 }) // 1 hour memory

    // Backing TTL of 50ms — cache must not out-live it.
    await cache.set('s1', 'M', 'value', { ttlSeconds: 0.05 })

    await new Promise((r) => setTimeout(r, 80))

    spy.resetCounters()
    await cache.get('s1', 'M')
    assert.equal(spy.getCalls, 1) // memory entry expired even though memoryTtl is huge
  })

  it('tracks size accurately and stays at the cap', async () => {
    const spy = new SpyStore()
    const cache = new CachedStore(spy, { maxEntries: 3 })

    await cache.set('s', 'A', 1)
    await cache.set('s', 'B', 2)
    await cache.set('s', 'C', 3)
    assert.equal(cache.size, 3)

    await cache.set('s', 'D', 4)
    await cache.set('s', 'E', 5)
    assert.equal(cache.size, 3)
  })
})

describe('CachedStore.close()', () => {
  it('closes the store it wraps, and is safe when that store has no close()', async () => {
    let closed = 0
    const backing = {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
      close: async () => {
        closed++
      },
    } as unknown as Store
    const cached = new CachedStore(backing)
    await cached.set('s1', 'M', { n: 1 })
    assert.equal(cached.size, 1)
    await cached.close()
    assert.equal(closed, 1)
    assert.equal(cached.size, 0)

    const bare = { get: async () => null, set: async () => {}, delete: async () => {} }
    await assert.doesNotReject(new CachedStore(bare as unknown as Store).close())
  })
})

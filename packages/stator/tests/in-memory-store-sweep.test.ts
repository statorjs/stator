import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { InMemoryStore, STORE_GRACE_SECONDS } from '../src/server/store.ts'

/**
 * The in-memory session store keeps a session that is due until it is
 * deleted, which the framework does when it expires the session. One that
 * nothing came to delete is dropped a day after it was due. Without that, a
 * store used with nothing to expire its sessions would hold every visitor's
 * snapshots for the life of the process.
 */

/** A day, which is how long past due a session is kept. */
const DAY = STORE_GRACE_SECONDS

const clock = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  return (seconds: number) => t.mock.timers.tick(seconds * 1000)
}

describe('InMemoryStore sweep', () => {
  it('drops sessions nothing came to delete, on a later write', async (t) => {
    const advance = clock(t)
    const store = new InMemoryStore()
    for (let i = 0; i < 50; i++) await store.set(`gone-${i}`, 'Cart', { n: i }, { ttlSeconds: 30 })
    assert.equal(store.size, 50)

    // Past due, and still held for whatever is to expire them.
    advance(120)
    await store.set('here', 'Cart', { n: 1 }, { ttlSeconds: 30 })
    assert.equal(store.size, 51)

    advance(DAY)
    await store.set('here', 'Cart', { n: 1 }, { ttlSeconds: 30 })
    assert.equal(store.size, 1)
    assert.deepEqual(await store.get('here', 'Cart'), { n: 1 })
  })

  it('keeps a session that is not long past due, and one with no expiry', async (t) => {
    const advance = clock(t)
    const store = new InMemoryStore()
    await store.set('long', 'Cart', 'a', { ttlSeconds: 3600 })
    await store.set('forever', 'Cart', 'b')
    await store.set('short', 'Cart', 'c', { ttlSeconds: 30 })

    advance(DAY + 120)
    await store.set('other', 'Cart', 'd', { ttlSeconds: 30 })
    assert.equal(await store.get('long', 'Cart'), 'a')
    assert.equal(await store.get('forever', 'Cart'), 'b')
    assert.equal(await store.has('short', 'Cart'), false)
    assert.equal(store.size, 3)
  })

  it('looks at most once a minute', async (t) => {
    const advance = clock(t)
    const store = new InMemoryStore()
    await store.set('a', 'Cart', 1, { ttlSeconds: 1 })
    advance(DAY + 61)
    await store.set('b', 'Cart', 1, { ttlSeconds: -DAY }) // sweeps `a`
    assert.equal(store.size, 1)

    advance(5)
    // `b` is long past due, and the next look is not.
    await store.set('c', 'Cart', 1, { ttlSeconds: 1 })
    assert.equal(store.size, 2)

    advance(60)
    await store.set('d', 'Cart', 1, { ttlSeconds: 1 })
    assert.equal(store.size, 2)
  })

  it('a session whose expiry was refreshed is kept', async (t) => {
    const advance = clock(t)
    const store = new InMemoryStore()
    await store.set('active', 'Cart', 1, { ttlSeconds: 90 })
    advance(60)
    await store.set('active', 'Cart', 2, { ttlSeconds: 90 })
    advance(60)
    await store.set('other', 'Cart', 1, { ttlSeconds: 90 })
    assert.equal(await store.get('active', 'Cart'), 2)
  })
})

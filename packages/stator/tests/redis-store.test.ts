import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { RedisSharedStore, RedisStore } from '../src/server/redis-store.ts'
import { STORE_GRACE_SECONDS } from '../src/server/store.ts'

/**
 * Real-Redis integration tests. In CI, the workflow's Redis service container
 * provides REDIS_URL; locally they skip unless one is exported. The point is
 * exercising the actual ioredis pipeline (HSET+EXPIRE, JSON round-trips,
 * corrupted-entry recovery) — a mock's fidelity is the thing under test.
 */
const REDIS_URL = process.env.REDIS_URL

describe('RedisStore (session)', { skip: !REDIS_URL }, () => {
  const prefix = `stator-test:${process.pid}:${Math.random().toString(36).slice(2, 8)}`
  const store = new RedisStore(REDIS_URL ?? '', prefix)

  after(async () => {
    await store.raw.del(`${prefix}:s1`)
    await store.close()
  })

  it('round-trips snapshots and reports has()', async () => {
    assert.equal(await store.get('s1', 'CartMachine'), null)
    assert.equal(await store.has('s1', 'CartMachine'), false)

    const snapshot = { value: ['idle'], context: { items: [{ id: 'p1', qty: 2 }] } }
    await store.set('s1', 'CartMachine', snapshot)
    assert.deepStrictEqual(await store.get('s1', 'CartMachine'), snapshot)
    assert.equal(await store.has('s1', 'CartMachine'), true)
  })

  it('keeps the hash a day past when the session is due, and refreshes both', async () => {
    await store.set('s1', 'CartMachine', { value: ['idle'], context: {} }, { ttlSeconds: 120 })
    const ttl = await store.raw.ttl(`${prefix}:s1`)
    assert.ok(ttl > STORE_GRACE_SECONDS + 60)
    assert.ok(ttl <= STORE_GRACE_SECONDS + 120)

    // A later write with a longer life moves the whole session.
    await store.set('s1', 'OtherMachine', { value: ['x'], context: {} }, { ttlSeconds: 600 })
    assert.ok((await store.raw.ttl(`${prefix}:s1`)) > STORE_GRACE_SECONDS + 120)
    const at = await store.expiresAt('s1')
    assert.ok(at !== null && at > Date.now() + 120_000 && at <= Date.now() + 600_000)
  })

  it('reports when the session expires', async () => {
    assert.equal(await store.expiresAt('nobody'), null)
    await store.set('s1', 'CartMachine', { value: ['idle'], context: {} }, { ttlSeconds: 120 })
    const at = await store.expiresAt('s1')
    assert.ok(at !== null && at > Date.now() + 60_000 && at <= Date.now() + 120_000)
  })

  it('treats corrupted entries as missing instead of crashing', async () => {
    await store.raw.hset(`${prefix}:s1`, 'BrokenMachine', '{not json')
    assert.equal(await store.get('s1', 'BrokenMachine'), null)
  })

  it('deleteSession removes the whole hash', async () => {
    await store.set('s1', 'CartMachine', { value: ['idle'], context: {} })
    await store.deleteSession('s1')
    assert.equal(await store.has('s1', 'CartMachine'), false)
  })

  describe('the order sessions fall due in', () => {
    const snapshot = { value: ['open'], context: {} }
    const mine = ['a', 'b', 'c', 'renamed']
    const ids = async (at = Number.POSITIVE_INFINITY, limit = 10) =>
      (await store.sessionsDue(at, limit)).map((session) => session.id)
    const clear = async () => {
      for (const sid of mine) await store.deleteSession(sid)
    }
    after(clear)

    it('is soonest first, and a session that is extended goes last', async () => {
      await clear()
      await store.set('a', 'Cart', snapshot, { ttlSeconds: 60 })
      await store.set('b', 'Cart', snapshot, { ttlSeconds: 120 })
      await store.set('c', 'Cart', snapshot, { ttlSeconds: 180 })
      assert.deepEqual(await ids(), ['a', 'b', 'c'])
      await store.set('a', 'Cart', snapshot, { ttlSeconds: 240 })
      assert.deepEqual(await ids(), ['b', 'c', 'a'])
      assert.deepEqual(await ids(Number.POSITIVE_INFINITY, 1), ['b'])
      assert.deepEqual(await ids(Date.now() + 150_000), ['b'])
      const [next] = await store.sessionsDue(Number.POSITIVE_INFINITY, 1)
      assert.equal(next?.dueAt, await store.expiresAt('b'))
    })

    it('holds a session that is due until it is deleted, which takes it off the list', async () => {
      await clear()
      await store.set('a', 'Cart', snapshot, { ttlSeconds: -5 })
      assert.deepEqual(await ids(Date.now()), ['a'])
      assert.deepEqual(await store.get('a', 'Cart'), snapshot)
      await store.deleteSession('a')
      assert.deepEqual(await ids(), [])
      assert.equal(await store.expiresAt('a'), null)
    })

    it('moves a session to its new id with the time it was due', async () => {
      await clear()
      await store.set('a', 'Cart', snapshot, { ttlSeconds: 60 })
      const due = await store.expiresAt('a')
      await store.renameSession('a', 'renamed')
      assert.equal(await store.expiresAt('renamed'), due)
      assert.deepEqual(await ids(), ['renamed'])
      assert.deepEqual(await store.get('renamed', 'Cart'), snapshot)
    })

    it('lists the sessions it holds, and not the list of when they are due', async () => {
      await clear()
      await store.set('a', 'Cart', snapshot, { ttlSeconds: 60 })
      await store.set('b', 'Cart', snapshot, { ttlSeconds: 60 })
      const listed: string[] = []
      for await (const sid of store.sessionIds()) listed.push(sid)
      assert.deepEqual(listed.filter((sid) => mine.includes(sid)).sort(), ['a', 'b'])
      assert.ok(listed.every((sid) => !sid.includes('due')))
    })

    it('says when a session written with no due time is dropped by Redis', async () => {
      await clear()
      await store.raw.hset(`${prefix}:a`, 'Cart', JSON.stringify(snapshot))
      await store.raw.expire(`${prefix}:a`, 300)
      const at = await store.expiresAt('a')
      assert.ok(at !== null && at > Date.now() + 200_000 && at <= Date.now() + 300_000)
      assert.deepEqual(await ids(), [])
    })
  })
})

describe('RedisSharedStore (app)', { skip: !REDIS_URL }, () => {
  const prefix = `stator-test-app:${process.pid}:${Math.random().toString(36).slice(2, 8)}`
  const store = new RedisSharedStore(REDIS_URL ?? '', prefix)

  after(async () => {
    await store.close()
  })

  it('round-trips app snapshots with no TTL', async () => {
    assert.equal(await store.loadAppMachine('BoardMachine'), null)
    const snapshot = { value: ['ready'], context: { total: 42 } }
    await store.saveAppMachine('BoardMachine', snapshot)
    assert.deepStrictEqual(await store.loadAppMachine('BoardMachine'), snapshot)
  })

  it('treats corrupted blobs as missing', async () => {
    const raw = new RedisStore(REDIS_URL ?? '', 'unused')
    await raw.raw.set(`${prefix}:CorruptMachine`, 'not-json{')
    assert.equal(await store.loadAppMachine('CorruptMachine'), null)
    await raw.raw.del(`${prefix}:CorruptMachine`, `${prefix}:BoardMachine`)
    await raw.close()
  })
})

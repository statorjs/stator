import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * A store answers which sessions are due in the order they fall due, whatever
 * life each was given.
 */
describe('the in-memory store, with sessions given different lives', () => {
  it('answers them soonest first, not in the order they were written', async () => {
    const store = new InMemoryStore()
    await store.set('long', 'M', 1, { ttlSeconds: 3600 })
    await store.set('short', 'M', 1, { ttlSeconds: 60 })
    await store.set('middle', 'M', 1, { ttlSeconds: 600 })

    const due = await store.sessionsDue(Number.POSITIVE_INFINITY, 10)
    assert.deepEqual(
      due.map((d) => d.id),
      ['short', 'middle', 'long'],
    )
    assert.deepEqual((await store.sessionsDue(Number.POSITIVE_INFINITY, 1))[0]?.id, 'short')
  })

  it('moves a session that is extended to where its new time puts it', async () => {
    const store = new InMemoryStore()
    await store.set('a', 'M', 1, { ttlSeconds: 60 })
    await store.set('b', 'M', 1, { ttlSeconds: 600 })
    await store.set('a', 'M', 2, { ttlSeconds: 3600 })
    const due = await store.sessionsDue(Number.POSITIVE_INFINITY, 10)
    assert.deepEqual(
      due.map((d) => d.id),
      ['b', 'a'],
    )
  })
})

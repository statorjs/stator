import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  type CollectionChange,
  collection,
  collectionOf,
  isCollection,
  isEntry,
  reportCollectionErrorsWith,
  resetCollections,
  reuseCollectionsByName,
} from '../src/collection/collection.ts'

/** Let the microtask a write schedules run. */
const flushed = () => new Promise<void>((done) => queueMicrotask(done))

function watch(c: { subscribe(l: (change: CollectionChange) => void): () => void }) {
  const seen: CollectionChange[] = []
  const stop = c.subscribe((change) => seen.push(change))
  return { seen, stop }
}

describe('collection', () => {
  beforeEach(() => {
    resetCollections()
    reuseCollectionsByName(false)
  })

  it('holds records by key, in the order first set', () => {
    const c = collection<number>({ name: 'n' })
    c.set('b', 2)
    c.set('a', 1)
    c.set('b', 3)
    assert.deepEqual(c.keys(), ['b', 'a'])
    assert.equal(c.get('b'), 3)
    assert.equal(c.get('missing'), undefined)
    assert.equal(c.has('a'), true)
    assert.equal(c.size, 2)
    assert.equal(isCollection(c), true)
  })

  it('announces every write since the last flush once', async () => {
    const c = collection<number>({ name: 'n' })
    const { seen } = watch(c)
    c.set('a', 1)
    c.set('b', 2)
    c.set('a', 3)
    assert.deepEqual(seen, [])
    await flushed()
    assert.deepEqual(seen, [{ changed: ['a', 'b'], removed: [], status: true }])
    c.set('b', 5)
    await flushed()
    assert.deepEqual(seen[1], { changed: ['b'], removed: [], status: false })
  })

  it('a write of the value already held announces nothing', async () => {
    const c = collection<number>({ name: 'n' })
    c.set('a', 1)
    await flushed()
    const { seen } = watch(c)
    c.set('a', 1)
    await flushed()
    assert.deepEqual(seen, [])
  })

  it('a delete announces the key as removed', async () => {
    const c = collection<number>({ name: 'n' })
    c.set('a', 1)
    await flushed()
    const { seen } = watch(c)
    assert.equal(c.delete('a'), true)
    assert.equal(c.delete('a'), false)
    await flushed()
    assert.deepEqual(seen, [{ changed: [], removed: ['a'], status: false }])
  })

  it('a key set and deleted between two flushes was never there', async () => {
    const c = collection<number>({ name: 'n' })
    c.markReady()
    await flushed()
    const { seen } = watch(c)
    c.set('a', 1)
    c.delete('a')
    await flushed()
    assert.deepEqual(seen, [])
  })

  it('a key deleted and set again between two flushes is a change', async () => {
    const c = collection<number>({ name: 'n' })
    c.set('a', 1)
    await flushed()
    const { seen } = watch(c)
    c.delete('a')
    c.set('a', 2)
    await flushed()
    assert.deepEqual(seen, [{ changed: ['a'], removed: [], status: false }])
  })

  it('is not ready until the first write or markReady', async () => {
    const empty = collection<number>({ name: 'empty' })
    assert.equal(empty.ready, false)
    const { seen } = watch(empty)
    empty.markReady()
    empty.markReady()
    await flushed()
    assert.equal(empty.ready, true)
    assert.deepEqual(seen, [{ changed: [], removed: [], status: true }])

    const written = collection<number>({ name: 'written' })
    written.set('a', 1)
    assert.equal(written.ready, true)
  })

  it('stale is announced when it changes and leaves the records alone', async () => {
    const c = collection<number>({ name: 'n' })
    c.set('a', 1)
    await flushed()
    const { seen } = watch(c)
    c.markStale()
    c.markStale()
    await flushed()
    assert.equal(c.stale, true)
    assert.equal(c.get('a'), 1)
    c.markStale(false)
    await flushed()
    assert.deepEqual(seen, [
      { changed: [], removed: [], status: true },
      { changed: [], removed: [], status: true },
    ])
    assert.equal(c.stale, false)
  })

  it('a listener reads the values that caused its call', async () => {
    const c = collection<number>({ name: 'n' })
    const read: Array<number | undefined> = []
    c.subscribe((change) => {
      for (const key of change.changed) read.push(c.get(key))
    })
    c.set('a', 1)
    c.set('a', 2)
    await flushed()
    assert.deepEqual(read, [2])
  })

  it('a write made by a listener goes out in the next flush', async () => {
    const c = collection<number>({ name: 'n' })
    const seen: string[][] = []
    c.subscribe((change) => {
      seen.push([...change.changed])
      if (change.changed.includes('a')) c.set('b', 1)
    })
    c.set('a', 1)
    await flushed()
    await flushed()
    assert.deepEqual(seen, [['a'], ['b']])
  })

  it('a stopped listener is not called', async () => {
    const c = collection<number>({ name: 'n' })
    const { seen, stop } = watch(c)
    stop()
    c.set('a', 1)
    await flushed()
    assert.deepEqual(seen, [])
  })

  it('a listener that throws is reported and does not stop the others', async () => {
    const c = collection<number>({ name: 'n' })
    const reported: Array<[string, unknown]> = []
    reportCollectionErrorsWith((name, err) => reported.push([name, err]))
    const boom = new Error('boom')
    c.subscribe(() => {
      throw boom
    })
    const { seen } = watch(c)
    c.set('a', 1)
    await flushed()
    assert.deepEqual(reported, [['n', boom]])
    assert.equal(seen.length, 1)
  })

  it('an entry is a handle with a key and its collection, and nothing to read', () => {
    const c = collection<{ label: string }>({ name: 'n' })
    c.set('a', { label: 'A' })
    const entry = c.entry('a')
    assert.equal(entry.key, 'a')
    assert.equal(isEntry(entry), true)
    assert.equal(collectionOf(entry), c)
    assert.deepEqual(Object.keys(entry), ['key'])
    assert.equal(isEntry({ key: 'a' }), false)
  })

  it('a name belongs to one collection', () => {
    collection({ name: 'taken' })
    assert.throws(() => collection({ name: 'taken' }), /a collection named "taken" already exists/)
    assert.throws(() => collection({ name: '' }), /needs a name/)
  })

  it('under the dev server a known name answers the collection that exists', () => {
    reuseCollectionsByName(true)
    const first = collection<number>({ name: 'kept' })
    first.set('a', 1)
    const again = collection<number>({ name: 'kept' })
    assert.equal(again, first)
    assert.equal(again.get('a'), 1)
  })
})

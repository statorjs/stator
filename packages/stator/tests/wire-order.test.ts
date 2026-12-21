import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { HOLD_MS, inOrder, orderState, resetOrder } from '../src/wire/order.ts'
import { advanceTimersAsync, useFakeTimers } from './helpers/mocks.ts'

/**
 * A live page is patched over two sockets, and the server numbers what it
 * sends. These drive the page's side with messages arriving out of order.
 */

let applied: string[]
const live = (stream: string, seq: number, label: string) =>
  inOrder({ stream, seq }, true, () => applied.push(label))
const answer = (stream: string, seq: number, label: string) =>
  inOrder({ stream, seq }, false, () => applied.push(label))

/** Whether a promise has settled, without waiting for it. */
async function settled(p: Promise<void>): Promise<boolean> {
  let done = false
  void p.then(() => {
    done = true
  })
  for (let i = 0; i < 5; i++) await Promise.resolve()
  return done
}

beforeEach(() => {
  applied = []
  orderState().resync = undefined
  resetOrder()
})

afterEach(() => {
  resetOrder()
  mock.timers.reset()
})

describe('message order on a live page', () => {
  it('applies a message with no place at once', async () => {
    await inOrder({}, false, () => applied.push('plain'))
    assert.deepEqual(applied, ['plain'])
  })

  it('applies an answer before a later stream message that arrived first', async () => {
    await live('a', 0, 'open')
    // The effect's patch reaches the page before the answer that precedes it.
    const later = live('a', 2, 'done')
    assert.equal(await settled(later), false)
    assert.deepEqual(applied, ['open'])
    await answer('a', 1, 'saving')
    await later
    assert.deepEqual(applied, ['open', 'saving', 'done'])
  })

  it('holds an answer until the stream messages before it have arrived', async () => {
    await live('a', 0, 'open')
    const early = answer('a', 2, 'mine')
    assert.equal(await settled(early), false)
    await live('a', 1, 'theirs')
    await early
    assert.deepEqual(applied, ['open', 'theirs', 'mine'])
  })

  it('applies a run of held messages in order', async () => {
    await live('a', 0, 'open')
    const three = live('a', 3, 'three')
    const two = live('a', 2, 'two')
    await answer('a', 1, 'one')
    await Promise.all([two, three])
    assert.deepEqual(applied, ['open', 'one', 'two', 'three'])
  })

  it('drops a message it has already applied', async () => {
    await live('a', 0, 'open')
    await answer('a', 1, 'once')
    await answer('a', 1, 'again')
    assert.deepEqual(applied, ['open', 'once'])
  })

  it('follows a new connection and drops what the old one still owed', async () => {
    await live('a', 0, 'open a')
    const stranded = live('a', 2, 'never')
    await live('b', 0, 'open b')
    await stranded
    // An answer computed for the connection that was replaced: the new
    // connection opened with the values it would have set.
    await answer('a', 1, 'stale answer')
    await live('b', 1, 'next')
    assert.deepEqual(applied, ['open a', 'open b', 'next'])
  })

  it('holds an answer for a connection whose opening message is still on its way', async () => {
    await live('a', 0, 'open a')
    const ahead = answer('b', 1, 'mine')
    assert.equal(await settled(ahead), false)
    await live('b', 0, 'open b')
    await ahead
    assert.deepEqual(applied, ['open a', 'open b', 'mine'])
  })

  it('gives up waiting after the hold time, drops what it held, and resyncs', async () => {
    useFakeTimers()
    const resync = mock.fn()
    orderState().resync = resync
    await live('a', 0, 'open')
    const stuck = live('a', 2, 'stuck')
    await advanceTimersAsync(HOLD_MS - 100)
    assert.equal(await settled(stuck), false)
    await advanceTimersAsync(200)
    await stuck
    assert.deepEqual(applied, ['open'])
    assert.equal(resync.mock.callCount(), 1)
  })

  it('does not resync when the gap fills in time', async () => {
    useFakeTimers()
    const resync = mock.fn()
    orderState().resync = resync
    await live('a', 0, 'open')
    const later = live('a', 2, 'two')
    await answer('a', 1, 'one')
    await later
    await advanceTimersAsync(HOLD_MS + 100)
    assert.equal(resync.mock.callCount(), 0)
  })

  it('keeps going when applying a message throws', async () => {
    const error = mock.method(console, 'error', () => {})
    await live('a', 0, 'open')
    await inOrder({ stream: 'a', seq: 1 }, true, () => {
      throw new Error('bad patch')
    })
    await live('a', 2, 'after')
    assert.deepEqual(applied, ['open', 'after'])
    assert.equal(error.mock.callCount(), 1)
    error.mock.restore()
  })
})

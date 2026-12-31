import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { expireSession } from '../src/server/sessions.ts'

/**
 * The session source says when a session opens a live page and when its last
 * connection to that page goes, with why. Read through real `/__sse` streams.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/presence-facts')
const GRACE = 60
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let app: StatorApp | undefined
const open: Array<{ close: () => void }> = []
afterEach(async () => {
  for (const conn of open.splice(0)) conn.close()
  await app?.close()
  app = undefined
})

/** `wait` is the app's `realtime.offlineAfterMs`, or `'default'` to set none. */
async function start(wait: number | 'default' = GRACE): Promise<void> {
  app = await createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    realtime: { pingMs: 1000, ...(wait === 'default' ? {} : { offlineAfterMs: wait }) },
  })
}

const log = () =>
  (app!.store.sharedInstance('RoomMachine')!.actor.getSnapshot() as { context: { log: string[] } })
    .context.log
const sessions = () =>
  (
    app!.store.sharedInstance('RoomMachine')!.actor.getSnapshot() as {
      context: { sessions: string[] }
    }
  ).context.sessions

/** Open a page's stream. Answers the cookie the server gave, and a way to
 *  close the connection as a browser that went away does. */
async function connect(id: string, client: string, cookie?: string) {
  const abort = new AbortController()
  const route = `GET /r/${id}`
  const res = await app!.fetch(
    new Request(
      `http://localhost/__sse?route=${encodeURIComponent(route)}&client=${client}&pattern=${encodeURIComponent('/r/:id')}`,
      { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal },
    ),
  )
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  await reader.read()
  const conn = {
    cookie: cookie ?? res.headers.getSetCookie().at(-1)!.split(';')[0]!,
    close: () => {
      abort.abort()
      reader.cancel().catch(() => {})
    },
    away: () =>
      app!.fetch(
        new Request(`http://localhost/__away?route=${encodeURIComponent(route)}&client=${client}`, {
          method: 'POST',
          headers: { Cookie: conn.cookie, Origin: 'http://localhost' },
        }),
      ),
  }
  open.push(conn)
  return conn
}

describe('a session that opens a live page', () => {
  it('is announced as connected, with the page and the session', async () => {
    await start()
    await connect('a', 'c1')
    await sleep(30)
    assert.deepEqual(log(), ['joined /r/:id a anonymous'])
    assert.equal(sessions().length, 1)
  })

  it('is announced once for two tabs on one page, and again for another page', async () => {
    await start()
    const first = await connect('a', 'c1')
    await connect('a', 'c2', first.cookie)
    await connect('b', 'c3', first.cookie)
    await sleep(30)
    assert.deepEqual(log(), ['joined /r/:id a anonymous', 'joined /r/:id b anonymous'])
    // One session, named the same way each time.
    assert.equal(new Set(sessions()).size, 1)
  })
})

describe('a session whose last connection to a page goes', () => {
  it('is announced as offline after a moment, and not while another tab is open', async () => {
    await start()
    const first = await connect('a', 'c1')
    const second = await connect('a', 'c2', first.cookie)
    first.close()
    await sleep(GRACE * 3)
    assert.deepEqual(log(), ['joined /r/:id a anonymous'])
    second.close()
    await sleep(GRACE * 3)
    assert.deepEqual(log(), ['joined /r/:id a anonymous', 'left a offline'])
  })

  it('is given half a minute to come back when the app sets no wait of its own', async () => {
    await start('default')
    const first = await connect('a', 'c1')
    first.close()
    // Long past the wait these tests set, and far short of the default.
    await sleep(GRACE * 5)
    assert.deepEqual(log(), ['joined /r/:id a anonymous'])
  })

  it('never left when its page reconnects within that moment', async () => {
    await start()
    const first = await connect('a', 'c1')
    first.close()
    await sleep(GRACE / 4)
    await connect('a', 'c1', first.cookie)
    await sleep(GRACE * 3)
    assert.deepEqual(log(), ['joined /r/:id a anonymous'])
  })

  it('is announced as asleep at once when the browser said the tab was hidden', async () => {
    await start()
    const first = await connect('a', 'c1')
    assert.equal((await first.away()).status, 204)
    first.close()
    await sleep(GRACE / 3)
    assert.deepEqual(log(), ['joined /r/:id a anonymous', 'left a asleep'])
    await sleep(GRACE * 3)
    assert.equal(log().length, 2)
  })

  it('is asleep too when the connection closed before the browser said so', async () => {
    await start()
    const first = await connect('a', 'c1')
    first.close()
    await sleep(GRACE / 4)
    await first.away()
    await sleep(GRACE / 3)
    assert.deepEqual(log(), ['joined /r/:id a anonymous', 'left a asleep'])
    await sleep(GRACE * 3)
    assert.equal(log().length, 2)
  })

  it('is announced as connected again when it comes back', async () => {
    await start()
    const first = await connect('a', 'c1')
    await first.away()
    first.close()
    await sleep(GRACE / 3)
    await connect('a', 'c1', first.cookie)
    await sleep(30)
    assert.deepEqual(log(), [
      'joined /r/:id a anonymous',
      'left a asleep',
      'joined /r/:id a anonymous',
    ])
  })

  it('is announced as offline at once when the session itself ends with the page open', async () => {
    await start()
    await connect('a', 'c1')
    await sleep(30)
    const sids: string[] = []
    for await (const sid of app!.store.persistence.sessionIds()) sids.push(sid)
    assert.equal(sids.length, 1)
    // As a session whose time has come is found: past due, and then expired.
    const inner = app!.store.persistence.inner
    await inner.set(sids[0]!, '__ref', await inner.get(sids[0]!, '__ref'), { ttlSeconds: -1 })
    await expireSession(app!.store, sids[0]!)

    assert.deepEqual(log(), ['joined /r/:id a anonymous', 'left a offline'])
    // Its connection closed with it, and is not announced a second time.
    await sleep(GRACE * 3)
    assert.equal(log().length, 2)
  })

  it('cannot be put to sleep by another session', async () => {
    await start()
    const mine = await connect('a', 'c1')
    const other = await connect('b', 'c9')
    // The other session names my connection. It is not theirs to speak for.
    await app!.fetch(
      new Request(`http://localhost/__away?route=${encodeURIComponent('GET /r/a')}&client=c1`, {
        method: 'POST',
        headers: { Cookie: other.cookie, Origin: 'http://localhost' },
      }),
    )
    mine.close()
    await sleep(GRACE * 3)
    assert.deepEqual(log().at(-1), 'left a offline')
  })
})

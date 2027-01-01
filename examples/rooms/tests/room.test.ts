import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath } from 'node:path'
import { InMemoryStore } from '@statorjs/stator/server'

// The table is a file, so the test and the app read the same one.
process.env.ROOMS_FILE = joinPath(mkdtempSync(joinPath(tmpdir(), 'rooms-')), 'rooms.json')
const { findRoom } = await import('../lib/rooms.ts')

/**
 * Rooms through the real app: pages, events and live connections, as a
 * browser makes them.
 */

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp

// How long a closed connection is given to come back before its session is
// announced as offline. Thirty seconds in a real app.
const GRACE = 60
// An id of the right shape that no room has.
const NOBODYS = 'a'.repeat(32)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The room's row once a write the test is waiting for has landed. The row
 *  is written by an effect, after the event is answered, so it is asked for
 *  until it shows what is expected and not after a fixed wait. */
async function rowWhen(id: string, landed: (row: NonNullable<Awaited<ReturnType<typeof findRoom>>>) => boolean) {
  const deadline = Date.now() + 3000
  for (;;) {
    const row = await findRoom(id)
    if (row && (landed(row) || Date.now() > deadline)) return row
    await sleep(10)
  }
}

/** A session store that can be told to lose every Visitor machine it holds,
 *  as a deploy that changed that machine's code does. */
class Sessions extends InMemoryStore {
  #lost: Set<string> | undefined
  loseVisitors() {
    this.#lost = new Set()
  }
  override async get(sessionId: string, machine: string) {
    if (machine === 'Visitor' && this.#lost && !this.#lost.has(sessionId)) {
      this.#lost.add(sessionId)
      return null
    }
    return super.get(sessionId, machine)
  }
}
const sessions = new Sessions()

/** Start the app. The sessions outlive it, as they do in a real store. */
async function start() {
  const { createDevApp } = await import('@statorjs/stator/dev')
  const config = {
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
    persistence: { session: sessions },
    realtime: { offlineAfterMs: GRACE },
  }
  app = await createDevApp(config)
}

before(start, { timeout: 30_000 })

const open: Array<{ close: () => void }> = []
after(async () => {
  for (const conn of open.splice(0)) conn.close()
  await app.close()
})

const cookieOf = (res: Response) => res.headers.getSetCookie().at(-1)?.split(';')[0]

/** Make a room as a new visitor. Answers its id and the maker's cookie. */
async function makeRoom(title: string) {
  const res = await app.fetch(
    new Request('http://test/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ title }),
    }),
  )
  const id = (await res.text()).match(/\/r\/([a-f0-9]{32})/)?.[1]
  assert.ok(id, 'the route answers with the room to go to')
  return { id, cookie: cookieOf(res)! }
}

let clients = 0
/** Open a room's page as a browser does: the live connection. A visitor with
 *  no cookie is given one. */
async function join(id: string, cookie?: string) {
  const abort = new AbortController()
  const route = `GET /r/${id}`
  const client = `c${++clients}`
  const res = await app.fetch(
    new Request(
      `http://test/__sse?route=${encodeURIComponent(route)}&client=${client}&pattern=${encodeURIComponent('/r/:id')}`,
      { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal },
    ),
  )
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  await reader.read()
  const mine = cookie ?? cookieOf(res)!
  let received = ''
  const decoder = new TextDecoder()
  ;(async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      received += decoder.decode(value)
    }
  })().catch(() => {})
  const conn = {
    cookie: mine,
    received: () => received,
    close: () => {
      abort.abort()
      reader.cancel().catch(() => {})
    },
    /** What the browser says when its tab is hidden. */
    hide: () =>
      app.fetch(
        new Request(`http://test/__away?route=${encodeURIComponent(route)}&client=${client}`, {
          method: 'POST',
          headers: { Cookie: mine, Origin: 'http://test' },
        }),
      ),
  }
  open.push(conn)
  await sleep(20)
  return conn
}

const page = async (id: string, cookie?: string) =>
  app.fetch(new Request(`http://test/r/${id}`, { headers: cookie ? { Cookie: cookie } : {} }))
const html = async (id: string, cookie?: string) => (await page(id, cookie)).text()

/** Send an event from a room's page, to the room the event names. */
const send = (id: string, cookie: string, { room, ...event }: { room?: string; type: string; [k: string]: unknown }) =>
  app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET /r/${id}`,
        'X-Stator-Pattern': '/r/:id',
        Cookie: cookie,
      },
      body: JSON.stringify({ machine: 'Room', key: room ?? id, event }),
    }),
  )

/** The names in the "here now" list, with a mark on the ones asleep. */
const present = async (id: string) =>
  [
    ...(await html(id))
      .split('class="here"')[1]!
      .split('</ul>')[0]!
      .matchAll(/<li [^>]*class="([^"]*)"[^>]*><span[^>]*>([^<]+)</g),
  ].map((m) => m[2] + (m[1]!.includes('asleep') ? ' (asleep)' : ''))

describe('a room', () => {
  it('is not found for an id nobody made, and nothing is started for it', async () => {
    assert.equal((await app.fetch(new Request('http://test/'))).status, 200)
    assert.equal((await page(NOBODYS)).status, 404)
    // An id the key's schema does not admit is not found either.
    assert.equal((await page('not-an-id')).status, 404)
    // An event aimed at a made-up room goes nowhere.
    const stranger = await join((await makeRoom('A real room')).id)
    await send(NOBODYS, stranger.cookie, { type: 'GIVE_NAME', room: NOBODYS, name: 'Mallory' })
    await sleep(20)
    assert.equal(await findRoom(NOBODYS), undefined)
    assert.equal((await page(NOBODYS)).status, 404)
  })

  it('shows two visitors to each other, and drops one who leaves', async () => {
    const { id, cookie } = await makeRoom('Friday')
    const ada = await join(id, cookie)
    const ben = await join(id)
    await send(id, ada.cookie, { type: 'GIVE_NAME', room: id, name: 'Ada' })
    await send(id, ben.cookie, { type: 'GIVE_NAME', room: id, name: 'Ben' })
    assert.deepEqual(await present(id), ['Ada', 'Ben'])

    // Ben hides the tab: still in the room, shown dimmed.
    assert.equal((await ben.hide()).status, 204)
    ben.close()
    await sleep(GRACE / 2)
    assert.deepEqual(await present(id), ['Ada', 'Ben (asleep)'])

    // Ben comes back, then closes the tab for good.
    const back = await join(id, ben.cookie)
    assert.deepEqual(await present(id), ['Ada', 'Ben'])
    back.close()
    await sleep(GRACE * 3)
    assert.deepEqual(await present(id), ['Ada'])
  })

  it('counts one vote for each visitor', async () => {
    const { id, cookie } = await makeRoom('Friday')
    const ada = await join(id, cookie)
    await send(id, ada.cookie, { type: 'GIVE_NAME', room: id, name: 'Ada' })
    await send(id, ada.cookie, { type: 'PROPOSE', room: id, text: 'Bowling' })
    await send(id, ada.cookie, { type: 'PROPOSE', room: id, text: 'Karaoke' })

    await send(id, ada.cookie, { type: 'VOTE', room: id, option: 'Bowling' })
    // The same visitor again, for the other option, and for the same one.
    const again = await send(id, ada.cookie, { type: 'VOTE', room: id, option: 'Karaoke' })
    // The room refuses, and the page that asked is told why.
    assert.equal(again.status, 422)
    assert.equal(((await again.json()) as { refusal: { code: string } }).refusal.code, 'voted')
    await send(id, ada.cookie, { type: 'VOTE', room: id, option: 'Bowling' })
    const room = await rowWhen(id, (row) => Object.keys(row.votes).length > 0)
    assert.deepEqual(Object.values(room.votes), ['Bowling'])
    // The visitor's own page stops offering a vote. Another visitor's does not.
    assert.ok(!(await html(id, ada.cookie)).includes('>Vote</button>'))
    const ben = await join(id)
    await send(id, ben.cookie, { type: 'GIVE_NAME', room: id, name: 'Ben' })
    assert.ok((await html(id, ben.cookie)).includes('>Vote</button>'))
    // A visitor who gave no name has no vote.
    const cy = await join(id)
    await send(id, cy.cookie, { type: 'VOTE', room: id, option: 'Karaoke' })
    await sleep(20)
    assert.equal(Object.keys((await findRoom(id))!.votes).length, 1)
  })

  it('is ended by the visitor who made it, and by nobody else', async () => {
    const { id, cookie } = await makeRoom('Friday')
    const ada = await join(id, cookie)
    const ben = await join(id)
    await send(id, ada.cookie, { type: 'GIVE_NAME', room: id, name: 'Ada' })
    await send(id, ben.cookie, { type: 'GIVE_NAME', room: id, name: 'Ben' })
    await send(id, ben.cookie, { type: 'PROPOSE', room: id, text: 'Bowling' })
    await send(id, ben.cookie, { type: 'PROPOSE', room: id, text: 'Karaoke' })
    await send(id, ben.cookie, { type: 'VOTE', room: id, option: 'Karaoke' })

    // Only the maker's page offers the button, and the room refuses the event
    // from anyone else whatever their page shows.
    assert.ok((await html(id, ada.cookie)).includes('End the vote'))
    assert.ok(!(await html(id, ben.cookie)).includes('End the vote'))
    const notBens = await send(id, ben.cookie, { type: 'END_VOTE', room: id })
    assert.equal(((await notBens.json()) as { refusal: { code: string } }).refusal.code, 'not-the-host')
    assert.ok(!(await html(id)).includes('The vote is over'))

    await send(id, ada.cookie, { type: 'END_VOTE', room: id })
    // Ben's open page is told, without asking.
    await sleep(20)
    assert.match(ben.received(), /Karaoke/)
    assert.match(await html(id), /The vote is over\. We are doing <strong[^>]*><span[^>]*>Karaoke/)
    const record = await rowWhen(id, (row) => row.closed)
    assert.equal(record.closed, true)
    // No page is handed a session's reference.
    assert.ok(record.host && !(await html(id, ada.cookie)).includes(record.host))

    // A closed room takes no more votes and still shows who is here.
    await send(id, ada.cookie, { type: 'VOTE', room: id, option: 'Bowling' })
    await sleep(20)
    assert.equal(Object.keys((await findRoom(id))!.votes).length, 1)
    assert.deepEqual(await present(id), ['Ada', 'Ben'])
    // Someone who opens the link late sees the winner, and is seen. Ben leaves.
    const cy = await join(id)
    await send(id, cy.cookie, { type: 'GIVE_NAME', room: id, name: 'Cy' })
    ben.close()
    await sleep(GRACE * 3)
    assert.deepEqual(await present(id), ['Ada', 'Cy'])
    assert.ok((await html(id, cy.cookie)).includes('The vote is over'))
  })

  it('keeps one room apart from another', async () => {
    const one = await makeRoom('Friday')
    const two = await makeRoom('Saturday')
    const ada = await join(one.id, one.cookie)
    await send(one.id, ada.cookie, { type: 'GIVE_NAME', room: one.id, name: 'Ada' })
    await send(one.id, ada.cookie, { type: 'PROPOSE', room: one.id, text: 'Bowling' })

    assert.deepEqual(await present(two.id), [])
    assert.ok(!(await html(two.id)).includes('Bowling'))
    // The maker of one room is not the host of the other.
    await send(one.id, ada.cookie, { type: 'END_VOTE', room: two.id })
    await sleep(20)
    assert.equal((await findRoom(two.id))!.closed, false)
    assert.equal((await findRoom(one.id))!.closed, false)
  })

  it('keeps its votes and its host through a restart, and refills who is here', async () => {
    const { id, cookie } = await makeRoom('Friday')
    const ada = await join(id, cookie)
    await send(id, ada.cookie, { type: 'GIVE_NAME', room: id, name: 'Ada' })
    await send(id, ada.cookie, { type: 'PROPOSE', room: id, text: 'Bowling' })
    await send(id, ada.cookie, { type: 'VOTE', room: id, option: 'Bowling' })
    await rowWhen(id, (row) => Object.keys(row.votes).length > 0)

    // The process stops. Every connection drops and nothing is announced.
    for (const conn of open.splice(0)) conn.close()
    await app.close()
    // A real restart is a new process. This one is not, so wait out the
    // moment in which a page that reconnects is taken never to have left.
    await sleep(GRACE * 3)
    sessions.loseVisitors()
    await start()

    // The room is read back from the table. Nobody is here yet.
    assert.match(await html(id), /Bowling<\/span><\/span><span class="votes"[^>]*><span[^>]*>1</)
    assert.deepEqual(await present(id), [])
    // Ada's session machine started over, so her first page asks her name again.
    assert.ok((await html(id, ada.cookie)).includes('Your name'))

    // Her page reconnects: she is here again, and the room tells her session
    // what it holds about her.
    const back = await join(id, ada.cookie)
    assert.deepEqual(await present(id), ['Ada'])
    const mine = await html(id, ada.cookie)
    assert.ok(!mine.includes('Your name'))
    assert.ok(!mine.includes('>Vote</button>'))
    assert.ok(mine.includes('End the vote'))

    // Her reference is the same, so she has voted and she is still the host.
    await send(id, back.cookie, { type: 'VOTE', room: id, option: 'Bowling' })
    await send(id, back.cookie, { type: 'END_VOTE', room: id })
    const room = await rowWhen(id, (row) => row.closed)
    assert.equal(Object.keys(room.votes).length, 1)
    assert.equal(room.closed, true)
  })
})

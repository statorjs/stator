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
const { findRoom, ROOM_LIFE_MS } = await import('../lib/rooms.ts')
const { readFile, writeFile } = await import('node:fs/promises')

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

/** Make a room from a ready-made question, as a new visitor. Answers its id
 *  and the maker's cookie. */
async function makeRoom(preset = 'friday', extra: Record<string, string> = {}) {
  const res = await app.fetch(
    new Request('http://test/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ preset, ...extra }),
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
const text = async (id: string, cookie?: string) =>
  (await html(id, cookie)).replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')

/** Send an event from a room's page, to the room the event names. */
const send = (
  id: string,
  cookie: string,
  { room, ...event }: { room?: string; type: string; [k: string]: unknown },
) =>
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
const refusal = async (res: Response) =>
  ((await res.json()) as { refusal?: { code: string } }).refusal?.code

/** The names in the "here now" list, with a mark on the ones asleep. */
const present = async (id: string) =>
  [
    ...(await html(id))
      .split('class="here"')[1]!
      .split('</ul>')[0]!
      .matchAll(/<li [^>]*class="([^"]*)"[^>]*><span[^>]*>([^<]+)</g),
  ].map((m) => m[2] + (m[1]!.includes('asleep') ? ' (asleep)' : ''))
/** How many votes an option has, as the page shows it. */
const votesFor = async (id: string, option: string) =>
  Number(new RegExp(`${option}\\s+(\\d+)`).exec(await text(id))?.[1])

const A_NAME = /^[A-Z][a-z]+ [A-Z][a-z]+$/

describe('a room', () => {
  it('is not found for an id nobody made, and nothing is started for it', async () => {
    assert.equal((await app.fetch(new Request('http://test/'))).status, 200)
    assert.equal((await page(NOBODYS)).status, 404)
    // An event for it is refused, and starts nothing.
    const stranger = (await makeRoom()).cookie
    const res = await send(NOBODYS, stranger, { type: 'VOTE', option: 'Bowling' })
    assert.notEqual(res.status, 200)
    assert.equal(await findRoom(NOBODYS), undefined)
  })

  it('asks one of the ready-made questions, and keeps nothing a visitor typed', async () => {
    const made = await makeRoom('lunch', { title: 'Something I typed', question: 'And this' })
    assert.ok((await text(made.id)).includes('Where is lunch?'))
    assert.ok(!(await html(made.id)).includes('typed'))
    assert.deepEqual(Object.keys((await findRoom(made.id))!).sort(), [
      'closed',
      'createdAt',
      'host',
      'people',
      'preset',
      'votes',
    ])

    // A question that is not on the list makes no room.
    const res = await app.fetch(
      new Request('http://test/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ preset: 'What I would rather ask' }),
      }),
    )
    assert.equal(res.status, 422)
  })

  it('gives each visitor a name, shows them to each other, and drops one who leaves', async () => {
    const { id, cookie } = await makeRoom()
    const ada = await join(id, cookie)
    const ben = await join(id)
    const names = await present(id)
    assert.equal(names.length, 2)
    assert.match(names[0]!, A_NAME)
    assert.match(names[1]!, A_NAME)
    assert.notEqual(names[0], names[1])
    // Each page says which of them its own visitor is.
    assert.match(await text(id, ada.cookie), new RegExp(`You are\\s+${names[0]}`))
    assert.match(await text(id, ben.cookie), new RegExp(`You are\\s+${names[1]}`))

    // A hidden tab says so and then lets its connection go. Its visitor is
    // asleep: still on the list, and shown dimmed.
    await ben.hide()
    ben.close()
    await sleep(20)
    assert.deepEqual(await present(id), [names[0], `${names[1]} (asleep)`])

    // Coming back wakes them.
    const back = await join(id, ben.cookie)
    assert.deepEqual(await present(id), names)

    // A tab that is closed says nothing, and its visitor is gone once the
    // wait is over.
    back.close()
    await sleep(GRACE * 3)
    assert.deepEqual(await present(id), [names[0]])
  })

  it('counts one vote for each visitor', async () => {
    const { id, cookie } = await makeRoom()
    const ada = await join(id, cookie)
    const ben = await join(id)

    assert.equal(((await (await send(id, ada.cookie, { type: 'VOTE', option: 'Bowling' })).json()) as { committed: boolean }).committed, true)
    // The same visitor again: the room refuses, and the page is told why.
    const again = await send(id, ada.cookie, { type: 'VOTE', option: 'Karaoke' })
    assert.equal(again.status, 422)
    assert.equal(await refusal(again), 'voted')
    await send(id, ben.cookie, { type: 'VOTE', option: 'Karaoke' })
    await sleep(20)
    assert.equal(await votesFor(id, 'Bowling'), 1)
    assert.equal(await votesFor(id, 'Karaoke'), 1)

    // Something that is not one of the options is nobody's vote.
    const cy = await join(id)
    const made = await send(id, cy.cookie, { type: 'VOTE', option: 'Something I typed' })
    assert.equal(((await made.json()) as { committed: boolean }).committed, false)
    assert.ok(!(await html(id)).includes('Something I typed'))

    // Someone who never opened the room's page has not arrived, and cannot vote.
    const stranger = (await makeRoom()).cookie
    assert.equal(await refusal(await send(id, stranger, { type: 'VOTE', option: 'Bowling' })), 'not-here')
  })

  it('is closed by the visitor who made it, and by nobody else', async () => {
    const { id, cookie } = await makeRoom()
    const ada = await join(id, cookie)
    const ben = await join(id)
    await send(id, ben.cookie, { type: 'VOTE', option: 'Karaoke' })
    await sleep(20)

    assert.ok((await html(id, ada.cookie)).includes('Close the poll'))
    assert.ok(!(await html(id, ben.cookie)).includes('Close the poll'))
    assert.equal(await refusal(await send(id, ben.cookie, { type: 'END_VOTE' })), 'not-the-host')
    assert.ok(!(await text(id)).includes('The poll is closed'))

    await send(id, ada.cookie, { type: 'END_VOTE' })
    // Ben's open page is told, without asking.
    await sleep(20)
    assert.ok(ben.received().includes('The poll is closed'))
    assert.match(await text(id), /The answer is\s+Karaoke/)

    // No more votes, and no reference to a session in anything a page is sent.
    const late = await send(id, ada.cookie, { type: 'VOTE', option: 'Bowling' })
    assert.equal(((await late.json()) as { committed: boolean }).committed, false)
    const record = (await findRoom(id))!
    for (const ref of [record.host!, ...Object.keys(record.people)]) {
      assert.ok(!(await html(id, ada.cookie)).includes(ref))
      assert.ok(!ben.received().includes(ref))
    }
  })

  it('keeps one room apart from another', async () => {
    const one = await makeRoom()
    const two = await makeRoom()
    const ada = await join(one.id, one.cookie)
    await send(one.id, ada.cookie, { type: 'VOTE', option: 'Bowling' })
    await sleep(20)
    assert.equal(await votesFor(two.id, 'Bowling'), 0)
    assert.deepEqual(await present(two.id), [])

    // An event from one room's page cannot be sent to another room.
    const res = await send(one.id, ada.cookie, { type: 'END_VOTE', room: two.id })
    assert.equal(res.status, 403)
    assert.equal((await findRoom(two.id))!.closed, false)
  })

  it('is forgotten a day after it was made', async () => {
    const { id } = await makeRoom()
    assert.equal((await page(id)).status, 200)
    const table = JSON.parse(await readFile(process.env.ROOMS_FILE!, 'utf8'))
    table[id].createdAt = Date.now() - ROOM_LIFE_MS - 1
    await writeFile(process.env.ROOMS_FILE!, JSON.stringify(table))
    assert.equal(await findRoom(id), undefined)
  })

  it('keeps its votes, its host and its names through a restart, and refills who is here', async () => {
    const { id, cookie } = await makeRoom()
    const ada = await join(id, cookie)
    const [name] = await present(id)
    await send(id, ada.cookie, { type: 'VOTE', option: 'Bowling' })
    await sleep(20)

    // The process stops. Every connection drops and nothing is announced.
    for (const conn of open.splice(0)) conn.close()
    await app.close()
    // A real restart is a new process. This one is not, so wait out the
    // moment in which a page that reconnects is taken never to have left.
    await sleep(GRACE * 3)
    sessions.loseVisitors()
    await start()

    // The room is read back from the table. Nobody is here yet.
    assert.equal(await votesFor(id, 'Bowling'), 1)
    assert.deepEqual(await present(id), [])
    // Ada's session machine started over, so her first page does not know her yet.
    assert.ok((await text(id, ada.cookie)).includes('joining'))

    // Her page reconnects: she is here again under the same name, and the
    // room tells her session what it holds about her.
    const back = await join(id, ada.cookie)
    assert.deepEqual(await present(id), [name])
    const mine = await text(id, ada.cookie)
    assert.match(mine, new RegExp(`You are\\s+${name}`))
    assert.ok(mine.includes('Your vote'))
    assert.ok(mine.includes('Close the poll'))

    // Her reference is the same, so she has voted and she is still the host.
    assert.equal(await refusal(await send(id, back.cookie, { type: 'VOTE', option: 'Karaoke' })), 'voted')
    await send(id, back.cookie, { type: 'END_VOTE' })
    await sleep(20)
    const room = (await findRoom(id))!
    assert.equal(Object.keys(room.votes).length, 1)
    assert.equal(room.closed, true)
  })
})

import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/index.ts'

/**
 * `sender().session` names the session an event came from, by a reference
 * that is not its id. A guard on a shared machine tells one visitor from
 * another by it, signed in or not.
 */

const fixture = resolve(fileURLToPath(import.meta.url), '../fixtures/sender-session')
let app: StatorApp

before(async () => {
  app = await createApp({
    machinesDir: resolve(fixture, 'machines'),
    routesDir: resolve(fixture, 'routes'),
    events: { gate: 'off' },
  })
})

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((c) => c.startsWith('stator_sid='))
    .at(-1)
    ?.split(';')[0]

async function visitor() {
  const cookie = cookieOf(await app.fetch(new Request('http://localhost/')))!
  const send = (machine: string, type: string) =>
    app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /',
          Origin: 'http://localhost',
          Cookie: cookie,
        },
        body: JSON.stringify({ machine, event: { type } }),
      }),
    )
  const post = (path: string) =>
    app.fetch(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { Origin: 'http://localhost', Cookie: cookie },
      }),
    )
  return { cookie, send, post }
}

const ballot = () =>
  (
    app.store.sharedInstance('Ballot')!.actor.getSnapshot() as {
      context: { voted: string[]; noted: Array<string | undefined> }
    }
  ).context

describe('sender().session', () => {
  it('tells one anonymous visitor from another on a shared machine', async () => {
    const ada = await visitor()
    const bo = await visitor()
    const before = ballot().voted.length

    const first = (await (await ada.send('Ballot', 'VOTE')).json()) as { committed: boolean }
    assert.equal(first.committed, true)
    const again = await ada.send('Ballot', 'VOTE')
    assert.equal(again.status, 422)
    assert.equal(((await again.json()) as { refusal: { code: string } }).refusal.code, 'voted')
    assert.equal(
      ((await (await bo.send('Ballot', 'VOTE')).json()) as { committed: boolean }).committed,
      true,
    )

    const voted = ballot().voted.slice(before)
    assert.equal(voted.length, 2)
    assert.notEqual(voted[0], voted[1])
  })

  it('is a reference and not the session’s id', async () => {
    const ada = await visitor()
    await ada.send('Ballot', 'VOTE')
    const ref = ballot().voted.at(-1)!
    assert.ok(!ada.cookie.includes(ref), 'the cookie does not carry it')
    assert.match(ref, /^[0-9a-f-]{36}$/)
  })

  it('is the same for an event a command route sends for the person', async () => {
    const ada = await visitor()
    assert.equal(await (await ada.post('/vote')).text(), 'counted')
    // The same session again, this time from the page: one vote is one vote.
    assert.equal(await (await ada.post('/vote')).text(), 'voted')
    assert.equal((await ada.send('Ballot', 'VOTE')).status, 422)
  })

  it('reaches an event a flow sends, as the session whose fact it was', async () => {
    const ada = await visitor()
    await ada.send('Ballot', 'VOTE')
    const own = ballot().voted.at(-1)
    await ada.send('Visitor', 'NOTE')
    assert.equal(ballot().noted.at(-1), own)
  })
})

describe('a page given its viewer', () => {
  const show = async (path: string, cookie?: string) => {
    const res = await app.fetch(
      new Request(`http://localhost${path}`, cookie ? { headers: { Cookie: cookie } } : {}),
    )
    return { res, text: await res.text() }
  }

  it('asks a shared machine what it holds about the person looking', async () => {
    const ada = await visitor()
    const bo = await visitor()
    await ada.send('Ballot', 'VOTE')
    assert.match((await show('/mine', ada.cookie)).text, /voted/)
    assert.match((await show('/mine', bo.cookie)).text, /not yet/)
  })

  it('is the reference the machine was told by sender().session', async () => {
    const ada = await visitor()
    await ada.send('Ballot', 'VOTE')
    const page = await show('/mine', ada.cookie)
    assert.match(page.text, /voted/)
    assert.ok(!page.text.includes(ballot().voted.at(-1)!), 'the page does not print it')
  })

  it('gives a first visit a session, so it is never cached', async () => {
    const { res } = await show('/mine')
    assert.ok(cookieOf(res), 'a session was made')
    assert.doesNotMatch(res.headers.get('Cache-Control') ?? '', /public/)
  })

  it('is not given to a page that does not say it reads it', async () => {
    const ada = await visitor()
    assert.match((await show('/unasked', ada.cookie)).text, /nobody/)
  })
})

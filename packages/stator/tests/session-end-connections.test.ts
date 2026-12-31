import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { InMemoryStore } from '../src/server/store.ts'
import GateMachine from './fixtures/session-end/machines/gate.ts'

/**
 * A live connection renders with the claims and session state it was opened
 * with. These cover the ways a session can end or change with the connection
 * still open, read through real `/__sse` streams.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/session-end')
const form = { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let app: StatorApp | undefined
const open: Array<ReadableStreamDefaultReader<Uint8Array>> = []
afterEach(async () => {
  for (const reader of open.splice(0)) await reader.cancel().catch(() => {})
  await app?.close()
  app = undefined
})

async function start(ttlSeconds: number): Promise<void> {
  app = await createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    sessions: { ttlSeconds },
    realtime: { pingMs: 40 },
    events: { gate: 'off' },
  })
}

const req = (path: string, init: RequestInit = {}) =>
  app!.fetch(new Request(`http://localhost${path}`, init))

const cookieOf = (res: Response): string | undefined =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .at(-1)

/** Sign in with no rotation, so the session id stays the one that connects. */
async function signIn(as = 'u1'): Promise<string> {
  const res = await req(`/claims?as=${as}`, { method: 'POST', headers: form, body: '' })
  return cookieOf(res)!
}

const writeClaims = (cookie: string, as?: string) =>
  req(as ? `/claims?as=${as}` : '/claims', {
    method: 'POST',
    headers: { ...form, Cookie: cookie },
    body: '',
  })

/** Send the session machine's event, as a visitor on `/hand` would. */
const ping = (cookie?: string) =>
  req('/__events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost',
      'X-Stator-Route': 'GET /hand',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ machine: 'PingMachine', event: { type: 'PING' } }),
  })

/** Open a page's stream and keep reading it. `ended` settles when the server
 *  hangs up. */
async function connect(path: string, cookie?: string) {
  const res = await req(`/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=c1`, {
    headers: cookie ? { Cookie: cookie } : {},
  })
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  open.push(reader)
  const state = { closed: false, text: '', cookie: cookie ?? cookieOf(res) }
  const decoder = new TextDecoder()
  void (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (chunk.done) {
        state.closed = true
        return
      }
      state.text += decoder.decode(chunk.value)
    }
  })()
  await sleep(60)
  return state
}

async function until(check: () => boolean, ms = 2000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (check()) return true
    await sleep(20)
  }
  return check()
}

describe('a live connection whose session ends', () => {
  it('is closed when the session expires in the store', async () => {
    await start(1)
    const cookie = await signIn()
    const conn = await connect('/member', cookie)
    assert.equal(conn.closed, false)

    assert.ok(await until(() => conn.closed), 'the stream was left open past the expiry')

    // Nothing reaches it afterwards: another visitor moves the shared machine.
    const seen = conn.text
    await ping()
    await sleep(100)
    assert.equal(conn.text, seen)
  })

  it('stays open while the session is in use', async () => {
    await start(1)
    const cookie = await signIn()
    const conn = await connect('/member', cookie)
    await sleep(600)
    assert.equal((await ping(cookie)).status, 200)
    await sleep(700)
    assert.equal(conn.closed, false, 'closed 1.3s in, though it was extended at 0.6s')
    assert.ok(await until(() => conn.closed), 'never closed after the extended expiry')
  })

  it('leaves a session with nothing stored alone', async () => {
    await start(1)
    const conn = await connect('/member')
    await sleep(1300)
    assert.equal(conn.closed, false)
  })

  it('is closed when its claims are cleared with no rotation', async () => {
    await start(3600)
    const cookie = await signIn()
    const conn = await connect('/member', cookie)
    assert.match(conn.text, /patches|stream/)

    await writeClaims(cookie)
    assert.ok(await until(() => conn.closed, 500))
  })

  it('is closed when its claims change, and not when the same claims are written again', async () => {
    await start(3600)
    const cookie = await signIn('u1')
    const conn = await connect('/member', cookie)

    await writeClaims(cookie, 'u1')
    await sleep(150)
    assert.equal(conn.closed, false, 'a write of the same claims closed the stream')

    await writeClaims(cookie, 'u2')
    assert.ok(await until(() => conn.closed, 500))
  })
})

describe('a request for a session whose time came while the server was not running', () => {
  it('is that of an anonymous visitor, under a new id', async () => {
    await start(3600)
    const cookie = await signIn()
    const sid = cookie.split('=')[1]!.split('.')[0]!
    const member = async (as: string) =>
      (await (await req('/member', { headers: { Cookie: as } })).text()).includes('id="member"')
    assert.equal(await member(cookie), true)

    // As a server that has just started finds it: past its time, and not
    // yet reached.
    const sessions = app!.store.persistence
    const claims = await sessions.inner.get(sid, '__claims')
    await sessions.inner.set(sid, '__claims', claims, { ttlSeconds: -1 })
    sessions.catchingUp = true

    const res = await req('/member', { headers: { Cookie: cookie } })
    assert.equal((await res.text()).includes('id="member"'), false)
    const issued = cookieOf(res)
    assert.ok(issued && !issued.includes(sid), 'the browser kept the id that expired')
    assert.equal(await sessions.inner.get(sid, '__claims'), null)
  })
})

describe('ending a session from outside it', () => {
  const sidOf = (cookie: string) => cookie.split('=')[1]!.split('.')[0]!
  const memberMarkup = async (cookie: string) =>
    (await (await req('/member', { headers: { Cookie: cookie } })).text()).includes('id="member"')
  /** Tell the gate whose sessions to end. A flow that hears it ends them. */
  const cut = (userId: string) => app!.dispatch(GateMachine, { type: 'CUT', userId })

  it('a flow ends the sessions a machine named and closes their live pages', async () => {
    await start(3600)
    const cookie = await signIn()
    const other = await signIn('u2')
    const conn = await connect('/member', cookie)
    const bystander = await connect('/member', other)
    assert.equal(await memberMarkup(cookie), true)

    await cut('u1')

    assert.ok(await until(() => conn.closed, 500))
    assert.equal(await memberMarkup(cookie), false)
    assert.equal(await app!.store.persistence.expiresAt?.(sidOf(cookie)), null)
    // Another person's session is untouched.
    assert.equal(bystander.closed, false)
    assert.equal(await memberMarkup(other), true)
  })

  it('a request refuses a session the search has not reached, and signing in again works', async () => {
    await start(3600)
    // The list of sessions never comes, as a large store's has not yet.
    const stored = app!.store.persistence.inner as { sessionIds: () => AsyncIterable<string> }
    stored.sessionIds = async function* () {
      await new Promise(() => {})
    }
    const cookie = await signIn()
    const other = await signIn('u2')

    await cut('u1')
    assert.notEqual(await app!.store.persistence.expiresAt?.(sidOf(cookie)), null)

    const refused = await req('/member', { headers: { Cookie: cookie } })
    assert.equal((await refused.text()).includes('id="member"'), false)
    assert.equal(await app!.store.persistence.expiresAt?.(sidOf(cookie)), null)
    const issued = cookieOf(refused)
    assert.ok(issued && sidOf(issued) !== sidOf(cookie), 'the browser kept the id that was ended')
    assert.equal(await memberMarkup(other), true)

    // The same person signs in again while the rule still stands.
    await sleep(5)
    const again = await signIn()
    assert.equal(await memberMarkup(again), true)
    assert.equal(await memberMarkup(again), true)
  })

  it('answers quietly for a person with no session', async () => {
    await start(3600)
    assert.equal((await cut('nobody')).committed, true)
  })

  it('a route has it done by telling the machine', async () => {
    await start(3600)
    const admin = await signIn('admin')
    const target = await signIn('u2')
    const conn = await connect('/member', target)

    const res = await req('/revoke?user=u2', {
      method: 'POST',
      headers: { ...form, Cookie: admin },
      body: '',
    })
    assert.equal(res.status, 200)
    assert.ok(await until(() => conn.closed, 500))
    assert.equal(await memberMarkup(target), false)
    assert.equal(await memberMarkup(admin), true)
  })

  it('finds a session that signing in gave a new id', async () => {
    await start(3600)
    const before = await signIn('anon')
    const res = await req('/login', {
      method: 'POST',
      headers: { ...form, Cookie: before },
      body: '',
    })
    const after = cookieOf(res)!
    assert.notEqual(sidOf(after), sidOf(before))
    assert.equal(await memberMarkup(after), true)

    await cut('u1')

    assert.equal(await memberMarkup(after), false)
  })

  it('a session that gains claims is given a new id, whether or not the route asks', async () => {
    await start(3600)
    const anonymous = cookieOf(await ping())!
    const res = await writeClaims(anonymous, 'u1')
    const signedIn = cookieOf(res)!
    assert.ok(signedIn && sidOf(signedIn) !== sidOf(anonymous), 'it kept the id it had')
    assert.equal(await memberMarkup(signedIn), true)
    assert.equal(await memberMarkup(anonymous), false)

    // Claims that change later, and a session made by the request that
    // signs it in, keep their id.
    assert.equal(cookieOf(await writeClaims(signedIn, 'u2')), undefined)
    const fresh = await signIn('u3')
    assert.equal(cookieOf(await writeClaims(fresh, 'u3')), undefined)
  })

  it('ends the session whose own request asked, once that request is answered', async () => {
    await start(3600)
    const cookie = await signIn()
    const res = await req('/revoke?user=u1', {
      method: 'POST',
      headers: { ...form, Cookie: cookie },
      body: '',
    })
    assert.equal(res.status, 200)
    let gone = false
    for (let waited = 0; waited < 500 && !gone; waited += 20) {
      gone = !(await memberMarkup(cookie))
      if (!gone) await sleep(20)
    }
    assert.ok(gone)
  })
})

describe('InMemoryStore.expiresAt', () => {
  it('answers null for a session it holds nothing for', async () => {
    assert.equal(await new InMemoryStore().expiresAt('nobody'), null)
  })

  it('answers when a write made the session due, and null once it is deleted', async () => {
    const store = new InMemoryStore()
    const before = Date.now()
    await store.set('s1', 'M', {}, { ttlSeconds: 1 })
    const at = await store.expiresAt('s1')
    assert.ok(at !== null && at >= before + 1000 && at <= Date.now() + 1000)
    // A session that is due is held until whatever expires it deletes it.
    await sleep(1050)
    assert.equal(await store.expiresAt('s1'), at)
    await store.deleteSession('s1')
    assert.equal(await store.expiresAt('s1'), null)
  })

  it('answers Infinity for data written with no expiry', async () => {
    const store = new InMemoryStore()
    await store.set('s1', 'M', {})
    assert.equal(await store.expiresAt('s1'), Number.POSITIVE_INFINITY)
  })
})

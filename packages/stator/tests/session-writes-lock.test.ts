import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { activeSessionLockCount } from '../src/server/session-lock.ts'
import { InMemoryStore, type Store } from '../src/server/store.ts'
import {
  loaderEntryFires,
  resetLoaderEntryFires,
} from './fixtures/entry-effects/machines/loader.ts'
import { sidCookie } from './helpers/session-cookie.ts'

/**
 * Every write to a session happens under that session's lock: a move or a
 * delete asked for by middleware, the claims, and the first save of a machine
 * a live connection starts.
 */

const here = dirname(fileURLToPath(import.meta.url))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A store that can hold one machine's next save still, and that notes
 *  whether a session lock was held at each write of the claims. */
class WatchedStore implements Store {
  readonly inner = new InMemoryStore()
  claimsWrites: Array<{ sid: string; locked: boolean }> = []
  private held: { machine: string; until: Promise<void>; reached: () => void } | undefined

  /** Hold the next save of `machine`. `paused` settles once a request is
   *  being held, and `open()` lets it go. */
  pauseNextSave(machine: string): { paused: Promise<void>; open: () => void } {
    let open!: () => void
    let reached!: () => void
    const until = new Promise<void>((r) => {
      open = r
    })
    const paused = new Promise<void>((r) => {
      reached = r
    })
    this.held = { machine, until, reached }
    return { paused, open }
  }

  get(sid: string, machine: string): Promise<unknown | null> {
    return this.inner.get(sid, machine)
  }
  async set(sid: string, machine: string, snapshot: unknown, opts?: { ttlSeconds?: number }) {
    if (machine === '__claims') {
      this.claimsWrites.push({ sid, locked: activeSessionLockCount() > 0 })
    }
    const held = this.held
    if (held?.machine === machine) {
      this.held = undefined
      held.reached()
      await held.until
    }
    return this.inner.set(sid, machine, snapshot, opts)
  }
  has(sid: string, machine: string): Promise<boolean> {
    return this.inner.has(sid, machine)
  }
  deleteSession(sid: string): Promise<void> {
    return this.inner.deleteSession(sid)
  }
  renameSession(from: string, to: string): Promise<void> {
    return this.inner.renameSession(from, to)
  }
  sessionIds(): AsyncIterable<string> {
    return this.inner.sessionIds()
  }
  expiresAt(sid: string): Promise<number | null> {
    return this.inner.expiresAt(sid)
  }
  sessionsDue(at: number, limit: number): Promise<Array<{ id: string; dueAt: number }>> {
    return this.inner.sessionsDue(at, limit)
  }
}

let app: StatorApp | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

async function boot(fixture: string): Promise<WatchedStore> {
  const store = new WatchedStore()
  const root = resolve(here, 'fixtures', fixture)
  app = await createApp({
    events: { gate: 'off' },
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    middlewareFile: resolve(here, 'fixtures/mw-claims-echo.ts'),
    persistence: { session: store },
  })
  return store
}

const req = (path: string, init: RequestInit = {}) =>
  app!.fetch(new Request(`http://localhost${path}`, init))
const sidIn = (res: Response): string | undefined =>
  res.headers
    .getSetCookie()
    .map((c) => /stator_sid=([^;.]+)/.exec(c)?.[1])
    .filter(Boolean)
    .at(-1)

/** Send ADD to the draft from its page, with any extra headers. */
const add = (sid: string, headers: Record<string, string> = {}) =>
  req('/__events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost',
      'X-Stator-Route': 'GET /draft',
      Cookie: sidCookie(sid),
      ...headers,
    },
    body: JSON.stringify({ machine: 'DraftMachine', event: { type: 'ADD' } }),
  })

describe('a session op from middleware, with an event in flight on the old id', () => {
  it('moves the session after the event has saved, so the save goes with it', async () => {
    const store = await boot('get-write-lock')
    const sid = randomUUID()
    await add(sid)
    const save = store.pauseNextSave('DraftMachine')
    const event = add(sid)
    await save.paused
    const rotate = req('/draft', { headers: { Cookie: sidCookie(sid), 'x-mw-rotate': '1' } })
    await sleep(30)
    save.open()
    const moved = sidIn(await rotate)!
    await event
    assert.notEqual(moved, sid)
    assert.equal(await store.inner.get(sid, 'DraftMachine'), null)
    assert.match(JSON.stringify(await store.inner.get(moved, 'DraftMachine')), /"count":2/)
  })

  it('deletes the session after the event has saved, so nothing is written back', async () => {
    const store = await boot('get-write-lock')
    const sid = randomUUID()
    await add(sid)
    const save = store.pauseNextSave('DraftMachine')
    const event = add(sid)
    await save.paused
    const clear = req('/missing', {
      headers: { Cookie: sidCookie(sid), 'x-mw-clear-session': '1' },
    })
    await sleep(30)
    save.open()
    await Promise.all([clear, event])
    assert.equal(await store.inner.get(sid, 'DraftMachine'), null)
  })

  it('carries claims the event request set to the new id', async () => {
    const store = await boot('get-write-lock')
    const sid = randomUUID()
    await add(sid)
    const save = store.pauseNextSave('DraftMachine')
    const event = add(sid, { 'x-set-claims': JSON.stringify({ userId: 'u1' }) })
    await save.paused
    const rotate = req('/missing', { headers: { Cookie: sidCookie(sid), 'x-mw-rotate': '1' } })
    await sleep(30)
    save.open()
    const moved = sidIn(await rotate)!
    await event
    assert.equal(await store.inner.get(sid, '__claims'), null)
    assert.deepEqual(await store.inner.get(moved, '__claims'), { userId: 'u1' })
  })
})

describe('the claims', () => {
  it('are written under the session lock, from a page request and from an event', async () => {
    const store = await boot('get-write-lock')
    const first = await req('/draft', { headers: { 'x-set-claims': JSON.stringify({ n: 1 }) } })
    const sid = sidIn(first)!
    await add(sid, { 'x-set-claims': JSON.stringify({ n: 2 }) })
    // The event's page is asked of the middleware too, which is a write of
    // its own.
    assert.ok(store.claimsWrites.length >= 2)
    assert.deepEqual(
      store.claimsWrites.filter((w) => !w.locked || w.sid !== sid),
      [],
    )
    assert.deepEqual(await store.inner.get(sid, '__claims'), { n: 2 })
  })

  it('are written once, under the lock, to the new id when a handler sets them and rotates', async () => {
    const store = await boot('.')
    const sid = sidIn(await req('/'))!
    const res = await req('/claims-rotate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'http://localhost',
        Cookie: sidCookie(sid),
      },
      body: '',
    })
    const moved = sidIn(res)!
    assert.notEqual(moved, sid)
    assert.deepEqual(store.claimsWrites, [{ sid: moved, locked: true }])
  })
})

describe('a live connection that is the first to load a machine', () => {
  it('saves the machine and runs its entry effect', async () => {
    resetLoaderEntryFires()
    const store = await boot('entry-effects')
    const sid = randomUUID()
    const res = await req(`/__sse?route=${encodeURIComponent('GET /live-loader')}&client=c1`, {
      headers: { Cookie: sidCookie(sid) },
    })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    void reader.read().catch(() => {})
    await sleep(80)
    await reader.cancel().catch(() => {})
    assert.equal(loaderEntryFires(), 1)
    assert.match(JSON.stringify(await store.inner.get(sid, 'LoaderMachine')), /"items":\["x","y"\]/)
  })
})

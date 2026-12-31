import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'
import { withSessionLock } from '../src/server/session-lock.ts'
import { InMemoryStore, type Store } from '../src/server/store.ts'
import { slow } from './fixtures/get-write-lock/routes/slow.ts'
import { waitFor } from './helpers/mocks.ts'
import { sidCookie } from './helpers/session-cookie.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures/get-write-lock')

/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void
  const opened = new Promise<void>((r) => {
    open = r
  })
  return { opened, open }
}

/**
 * A store that records every call and can hold ONE call still: the next `get`
 * or `set` of a machine, after the inner store has answered (a `get`) or
 * before it is written (a `set`). That freezes a request at the exact point
 * where what it read has gone stale, or where what it is about to write has.
 */
class PausableStore implements Store {
  calls: Array<{ op: 'get' | 'set'; machine: string }> = []
  private pause: { op: 'get' | 'set'; machine: string; until: Promise<void> } | undefined
  private reached = gate()
  private inner = new InMemoryStore()

  /** Hold the next `op` on `machine` until the returned `open()` is called.
   *  `paused` settles once a request is being held. */
  pauseNext(op: 'get' | 'set', machine: string): { paused: Promise<void>; open: () => void } {
    const g = gate()
    this.reached = gate()
    this.pause = { op, machine, until: g.opened }
    return { paused: this.reached.opened, open: g.open }
  }

  private async hold(op: 'get' | 'set', machine: string): Promise<void> {
    const pause = this.pause
    if (pause?.op !== op || pause.machine !== machine) return
    this.pause = undefined
    this.reached.open()
    await pause.until
  }

  async get(sid: string, machine: string): Promise<unknown | null> {
    this.calls.push({ op: 'get', machine })
    const value = await this.inner.get(sid, machine)
    await this.hold('get', machine)
    return value
  }
  async set(
    sid: string,
    machine: string,
    snapshot: unknown,
    opts?: { ttlSeconds?: number },
  ): Promise<void> {
    this.calls.push({ op: 'set', machine })
    await this.hold('set', machine)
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

async function boot() {
  const store = new PausableStore()
  const app = await createApp({
    // These pages render no control that sends ADD.
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
    persistence: { session: store },
  })
  return { app, store }
}
type App = Awaited<ReturnType<typeof boot>>['app']

const newCookie = () => sidCookie(randomUUID())
const sidOf = (cookie: string) => cookie.split('=')[1]!

const get = async (app: App, path: string, cookie?: string) =>
  app.fetch(new Request(`http://localhost${path}`, { headers: cookie ? { Cookie: cookie } : {} }))

const add = (app: App, cookie: string, page = '/draft') =>
  app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET ${page}`,
        Cookie: cookie,
      },
      body: JSON.stringify({ machine: 'DraftMachine', event: { type: 'ADD' } }),
    }),
  )

const countOf = async (app: App, cookie: string) => {
  const html = await (await get(app, '/draft', cookie)).text()
  return Number(html.match(/Count: <span[^>]*>(\d+)</)?.[1])
}

/** Long enough for a request that nothing is holding back to finish. */
const settle = () => new Promise((r) => setTimeout(r, 50))

describe('a GET that saves a freshly created machine', () => {
  // Each case freezes a GET on a new session part-way through, sends a POST
  // that commits ADD, then lets the GET go. Whatever the order they end up
  // running in, the committed ADD has to survive.
  for (const path of ['/draft', '/draft.json']) {
    for (const op of ['get', 'set'] as const) {
      const where =
        op === 'get' ? 'after reading that the store has nothing' : 'before writing its snapshot'
      it(`${path} held ${where} does not overwrite a POST's commit`, async () => {
        const { app, store } = await boot()
        const cookie = newCookie()

        const held = store.pauseNext(op, 'DraftMachine')
        const page = get(app, path, cookie)
        await held.paused

        const post = add(app, cookie)
        await settle()
        held.open()

        assert.equal((await post).status, 200)
        assert.equal((await page).status, 200)
        assert.equal(await countOf(app, cookie), 1)
      })
    }
  }

  it('saves the machine once, and a later GET of the same session writes nothing', async () => {
    const { app, store } = await boot()
    const cookie = newCookie()

    await get(app, '/draft', cookie)
    assert.equal(store.calls.filter((c) => c.op === 'set').length, 1)

    await get(app, '/draft', cookie)
    await get(app, '/draft.json', cookie)
    assert.equal(store.calls.filter((c) => c.op === 'set').length, 1)
  })
})

describe('what a GET does not wait for', () => {
  it('a POST is not held up by a page whose render is still waiting on a defer', async () => {
    const { app } = await boot()
    const cookie = newCookie()
    const render = gate()
    slow.wait = render.opened
    try {
      let rendered = false
      const page = get(app, '/slow', cookie).then((res) => {
        rendered = true
        return res
      })
      await settle()

      const post = await add(app, cookie, '/slow')
      assert.equal(post.status, 200)
      assert.equal(((await post.json()) as { committed: boolean }).committed, true)
      assert.equal(rendered, false)

      render.open()
      assert.equal((await page).status, 200)
      assert.equal(await countOf(app, cookie), 1)
    } finally {
      render.open()
      slow.wait = Promise.resolve()
    }
  })

  it('a page that reads no session machine takes no lock and touches no store', async () => {
    const { app, store } = await boot()
    const cookie = newCookie()
    // Both ids such a GET could render under are locked for the whole test.
    const release = gate()
    const locks = [sidOf(cookie), '@anonymous'].map((sid) =>
      withSessionLock(sid, () => release.opened),
    )
    try {
      const anonymous = await waitFor(() => get(app, '/clock'))
      assert.equal(anonymous.status, 200)
      assert.equal(anonymous.headers.get('set-cookie'), null)

      const returning = await get(app, '/clock', cookie)
      assert.equal(returning.status, 200)
      assert.equal(returning.headers.get('set-cookie'), null)

      assert.deepStrictEqual(
        store.calls.filter((c) => c.op === 'set'),
        [],
      )
      assert.deepStrictEqual(
        store.calls.filter((c) => c.machine.endsWith('Machine')),
        [],
      )
    } finally {
      release.open()
      await Promise.all(locks)
    }
  })
})

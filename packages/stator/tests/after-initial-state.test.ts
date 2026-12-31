import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'
import { revokeSession } from '../src/server/sessions.ts'
import { waitFor } from './helpers/mocks.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures/after-initial')

const boot = () =>
  createApp({
    // One test posts an event its page does not render.
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
  })
type App = Awaited<ReturnType<typeof boot>>

const statusOf = (html: string) => html.match(/Status: <span[^>]*>([^<]*)</)?.[1]

const get = (app: App, path: string, cookie?: string) =>
  app.fetch(new Request(`http://localhost${path}`, { headers: cookie ? { Cookie: cookie } : {} }))

const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!

const elapses = (app: App, path: string, cookie?: string) =>
  waitFor(
    async () => {
      assert.equal(statusOf(await (await get(app, path, cookie)).text()), 'elapsed')
    },
    { timeout: 2000, interval: 10 },
  )

/** Wait past the 20ms delay without a request, so nothing but the timer can
 *  have moved the machine by the time it is next read. */
const pastTheDelay = () => new Promise((r) => setTimeout(r, 120))

describe('an `after` timer on a fresh machine’s initial state', () => {
  it('fires for a session machine first created by a page GET', async () => {
    const app = await boot()
    const first = await get(app, '/session')
    const cookie = cookieOf(first)
    assert.equal(statusOf(await first.text()), 'waiting')

    await pastTheDelay()
    assert.equal(statusOf(await (await get(app, '/session', cookie)).text()), 'elapsed')
  })

  it('does not fire into a session that was revoked', async () => {
    const app = await boot()
    const sid = cookieOf(await get(app, '/session')).split('=')[1]!
    await revokeSession(app.store, sid)

    await pastTheDelay()
    // The timer finds no session and writes nothing back.
    assert.equal(await app.store.persistence.has(sid, 'SessionCountdownMachine'), false)
  })

  it('fires while the page is being reloaded more often than the delay', async () => {
    const app = await boot()
    const cookie = cookieOf(await get(app, '/session'))
    await elapses(app, '/session', cookie)
  })

  it('fires for a session machine first created by a data route GET', async () => {
    const app = await boot()
    const first = await get(app, '/status.json')
    const cookie = cookieOf(first)
    assert.deepStrictEqual(await first.json(), { status: 'waiting' })

    await pastTheDelay()
    assert.deepStrictEqual(await (await get(app, '/status.json', cookie)).json(), {
      status: 'elapsed',
    })
  })

  it('fires for a session machine first created by an event sent to another machine', async () => {
    const app = await boot()
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /both' },
        body: JSON.stringify({ machine: 'BystanderMachine', event: { type: 'POKE' } }),
      }),
    )
    assert.equal(res.status, 200)
    const cookie = cookieOf(res)

    await pastTheDelay()
    assert.equal(statusOf(await (await get(app, '/both', cookie)).text()), 'elapsed')
  })

  it('does not fire once the app is closed', async () => {
    const app = await boot()
    await get(app, '/session')
    const sids: string[] = []
    for await (const sid of app.store.persistence.sessionIds()) sids.push(sid)
    assert.equal(sids.length, 1)
    const stateOf = (snapshot: unknown) => (snapshot as { value: string[] } | null)?.value
    const shared = () => app.store.sharedInstance('AppCountdownMachine')!.actor.getSnapshot().value
    const before = {
      session: stateOf(await app.store.persistence.get(sids[0]!, 'SessionCountdownMachine')),
      shared: shared(),
    }

    await app.close()
    await pastTheDelay()

    // Read from the store, since a request would restore the machine and arm
    // its timer again.
    assert.deepEqual(
      stateOf(await app.store.persistence.get(sids[0]!, 'SessionCountdownMachine')),
      before.session,
    )
    assert.deepEqual(shared(), before.shared)
  })

  it('fires for a shared machine at boot', async () => {
    const app = await boot()
    await elapses(app, '/app')
  })
})

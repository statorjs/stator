import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures/app-machine-events')

const boot = () =>
  createApp({
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
  })

const countOf = (html: string) => html.match(/Count: <span[^>]*>([^<]*)</)?.[1]

describe('app machines at /__events', () => {
  it('refuses a browser event to an app machine with 403, leaving state untouched', async () => {
    const app = await boot()
    const page = await app.fetch(new Request('http://localhost/tally'))
    assert.equal(countOf(await page.text()), '0')

    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /tally',
        },
        body: JSON.stringify({ machine: 'TallyMachine', event: { type: 'BUMP' } }),
      }),
    )
    assert.equal(res.status, 403)
    assert.match((await res.json()).error, /app machine "TallyMachine".*session machine/)

    const after = await app.fetch(new Request('http://localhost/tally'))
    assert.equal(countOf(await after.text()), '0')
  })
})

describe('dispatchToApp result', () => {
  const root = resolve(here, 'fixtures/refusals')
  const bootRefusals = () =>
    createApp({ machinesDir: resolve(root, 'machines'), routesDir: resolve(root, 'routes') })

  it('carries the refusal beside committed: false when the guard gave a reason', async () => {
    const app = await bootRefusals()
    const { default: Inbox } = await import('./fixtures/refusals/machines/inbox.ts')
    // MirrorMachine subscribes to `delivered` and refuses it with a reason:
    // the origin committed, so the caller sees no refusal.
    assert.deepStrictEqual(await app.dispatchToApp(Inbox, { type: 'DELIVER', id: 'd1' }), {
      committed: true,
    })
    assert.deepStrictEqual(await app.dispatchToApp(Inbox, { type: 'DELIVER', id: 'd1' }), {
      committed: false,
      refusal: { code: 'duplicate', source: 'guard', message: 'Seen before.' },
    })
  })

  it('a bare refusal is committed: false with no refusal key', async () => {
    const app = await bootRefusals()
    const { default: Inbox } = await import('./fixtures/refusals/machines/inbox.ts')
    const result = await app.dispatchToApp(Inbox, { type: 'IGNORE' })
    assert.deepStrictEqual(result, { committed: false })
    assert.equal('refusal' in result, false)
  })
})

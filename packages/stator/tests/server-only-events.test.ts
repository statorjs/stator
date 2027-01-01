import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'
import { browserAllowed, defineMachine, events, serverOnly } from '../src/server/define-machine.ts'
import { waitFor } from './helpers/mocks.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures/server-only')

const boot = () =>
  createApp({
    // These fixtures post events their pages do not render.
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
  })
type App = Awaited<ReturnType<typeof boot>>

const statusOf = (html: string) => html.match(/Status: <span[^>]*>([^<]*)</)?.[1]

const get = (app: App, cookie?: string) =>
  app.fetch(new Request('http://localhost/pay', { headers: cookie ? { Cookie: cookie } : {} }))

const post = (app: App, cookie: string, event: object) =>
  app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /pay',
        Cookie: cookie,
      },
      body: JSON.stringify({ machine: 'PayMachine', event }),
    }),
  )

describe('defineMachine — serverOnly normalization', () => {
  it('defaults to [] when omitted', () => {
    const m = defineMachine({
      name: 'A',
      lifecycle: 'session',
      events: events({ X: browserAllowed() }),
      context: {},
      initial: 's',
      states: { s: {} },
    })
    assert.deepStrictEqual(m.serverOnly, [])
  })

  it('passes the declared list through', () => {
    const m = defineMachine({
      name: 'B',
      lifecycle: 'session',
      events: events({ X: browserAllowed(), DONE: serverOnly() }),
      context: {},
      initial: 's',
      states: { s: {} },
    })
    assert.deepStrictEqual(m.serverOnly, ['DONE'])
  })
})

describe('serverOnly wire gate at /__events', () => {
  it('rejects a forged server-only completion with 403, leaving state untouched', async () => {
    const app = await boot()
    const r1 = await get(app)
    const cookie = r1.headers.get('set-cookie')!.split(';')[0]!
    assert.equal(statusOf(await r1.text()), 'idle')

    const forged = await post(app, cookie, { type: 'CHARGE_APPROVED', receiptId: 'rcpt_forged' })
    assert.equal(forged.status, 403)
    assert.match((await forged.json()).error, /server-only/)

    // The forgery changed nothing — still idle, no receipt.
    assert.equal(statusOf(await (await get(app, cookie)).text()), 'idle')
  })

  it('allows the client intent event, and the server-only completion still settles via the effect', async () => {
    const app = await boot()
    const r1 = await get(app)
    const cookie = r1.headers.get('set-cookie')!.split(';')[0]!

    // CHARGE is a legitimate client event — not server-only — so it passes.
    const charge = await post(app, cookie, { type: 'CHARGE' })
    assert.notEqual(charge.status, 403)

    // The charge effect returns CHARGE_APPROVED on the INTERNAL dispatch path
    // (never /__events), so the gate can't block it: the machine reaches `paid`.
    await waitFor(
      async () => {
        assert.equal(statusOf(await (await get(app, cookie)).text()), 'paid')
      },
      { timeout: 2000, interval: 10 },
    )
  })

  it('does not 403 events that are not declared server-only', async () => {
    const app = await boot()
    const cookie = (await get(app)).headers.get('set-cookie')!.split(';')[0]!
    // CHARGE isn't in serverOnly; unknown-but-not-server-only events also aren't gated here.
    assert.notEqual((await post(app, cookie, { type: 'CHARGE' })).status, 403)
  })
})

describe('serverOnly turns an event away before its guard', () => {
  it('a server-only event a guard would refuse with a reason gets its 403 and no refusal key', async () => {
    const fixture = resolve(here, 'fixtures/refusals')
    const app = await createApp({
      events: { gate: 'off' },
      machinesDir: resolve(fixture, 'machines'),
      routesDir: resolve(fixture, 'routes'),
    })
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /desk' },
        body: JSON.stringify({ machine: 'DeskMachine', event: { type: 'AUDIT_OK' } }),
      }),
    )
    assert.equal(res.status, 403)
    assert.deepStrictEqual(await res.json(), { error: 'event type "AUDIT_OK" is server-only' })
  })
})

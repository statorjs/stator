import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Refusal } from '../src/engine/index.ts'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { validateEvent } from '../src/server/validate-event.ts'
import { calls } from './fixtures/event-schemas/lib/schema.ts'
import Desk from './fixtures/event-schemas/machines/desk.ts'
import Ledger from './fixtures/event-schemas/machines/ledger.ts'
import { sidCookie } from './helpers/session-cookie.ts'

/**
 * Where an event comes in from outside, its payload is checked against the
 * schema its machine declared: `/__events`, an API route's `dispatch`, and
 * `dispatchToApp`. A failure is a refusal and the machine is never sent the
 * event; a success hands the machine the schema's output. What the engine
 * raises itself is not checked again.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/event-schemas')

const boot = (extra: Record<string, unknown> = { events: { gate: 'off' } }): Promise<StatorApp> =>
  createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    ...extra,
  })

/** One browser session against one app. */
function session(app: StatorApp) {
  const cookie = sidCookie(crypto.randomUUID())
  const post = async (body: unknown): Promise<[number, any]> => {
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /desk',
          Origin: 'http://localhost',
          Cookie: cookie,
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )
    const text = await res.text()
    try {
      return [res.status, JSON.parse(text)]
    } catch {
      return [res.status, text]
    }
  }
  return {
    cookie,
    post,
    send: (machine: string, event: Record<string, unknown>, eventId?: string) =>
      post({ machine, event, ...(eventId ? { eventId } : {}) }),
    /** What a machine's handlers recorded, read off the page. */
    log: async (id: 'desk' | 'plain'): Promise<string> => {
      const page = await app.fetch(
        new Request('http://localhost/desk', { headers: { Cookie: cookie } }),
      )
      const html = await page.text()
      return html.match(new RegExp(`<p id="${id}">(?:<span[^>]*>)?([^<]*)<`))?.[1] ?? ''
    },
  }
}

describe('/__events with a schema', () => {
  it('refuses a payload that fails its schema: 422, the envelope, one issue per bad field', async () => {
    const s = session(await boot())
    assert.deepStrictEqual(
      await s.send('SchemaDesk', { type: 'REGISTER', name: 7, seats: 'three' }),
      [
        422,
        {
          patches: [],
          directives: [],
          committed: false,
          refusal: {
            code: 'invalid',
            source: 'schema',
            issues: [
              { path: ['name'], message: 'Expected a string.' },
              { path: ['seats'], message: 'Expected a number.' },
            ],
          },
        },
      ],
    )
    // The machine was never sent it.
    assert.equal(await s.log('desk'), 'empty')
  })

  it('hands the machine the schema’s output: undeclared keys gone, transforms applied', async () => {
    const s = session(await boot())
    const [status, body] = await s.send('SchemaDesk', {
      type: 'REGISTER',
      name: 'Ada',
      seats: 3,
      admin: true,
    })
    assert.equal(status, 200)
    assert.equal(body.committed, true)
    await s.send('SchemaDesk', { type: 'SCHEDULE', at: '2026-01-02T03:04:05.000Z' })
    assert.equal(
      await s.log('desk'),
      'REGISTER name,seats,type Ada 3 | SCHEDULE 2026-01-02T03:04:05.000Z',
    )
  })

  it('reduces an event declared null to its type', async () => {
    const s = session(await boot())
    await s.send('SchemaDesk', { type: 'CLOSE', reason: 'x', admin: true })
    assert.equal(await s.log('desk'), 'CLOSE type')
  })

  it('awaits a schema that validates asynchronously', async () => {
    const s = session(await boot())
    assert.equal((await s.send('SchemaDesk', { type: 'LOOKUP', id: 5 }))[0], 422)
    assert.equal((await s.send('SchemaDesk', { type: 'LOOKUP', id: 'a1' }))[0], 200)
    assert.equal(await s.log('desk'), 'LOOKUP a1')
  })

  it('carries at most 32 issues, with numeric path segments kept as numbers', async () => {
    const s = session(await boot())
    const [status, body] = await s.send('SchemaDesk', { type: 'FLOOD' })
    assert.equal(status, 422)
    assert.equal(body.refusal.issues.length, 32)
    assert.deepStrictEqual(body.refusal.issues[3], { path: ['items', 3], message: 'Problem 3.' })
  })

  it('refuses an event marked serverOnly in the map with the 403, and no issues', async () => {
    const s = session(await boot())
    const before = calls.n
    const [status, body] = await s.send('SchemaDesk', { type: 'SETTLED', receipt: 5 })
    assert.equal(status, 403)
    assert.deepStrictEqual(Object.keys(body), ['error'])
    assert.match(body.error, /server-only/)
    assert.equal(calls.n, before)
  })

  it('does not ask the schema about an event the page does not offer', async () => {
    // The default gate. The fixture's page sends nothing, so it offers nothing.
    const s = session(await boot({}))
    const before = calls.n
    const [status, body] = await s.send('SchemaDesk', { type: 'REGISTER', name: 7 })
    assert.equal(status, 403)
    assert.deepStrictEqual(Object.keys(body), ['error'])
    assert.equal(calls.n, before)
  })

  it('leaves a machine with no map alone: extra keys and wrong types pass, as before', async () => {
    const s = session(await boot())
    const [status, body] = await s.send('PlainDesk', { type: 'NOTE', text: 5, extra: true })
    assert.equal(status, 200)
    assert.equal(body.committed, true)
    assert.equal('refusal' in body, false)
    assert.equal(await s.log('plain'), 'NOTE extra,text,type number')
  })

  it('is a server error, not a refusal, when a schema yields something that is not an object', async () => {
    const s = session(await boot())
    assert.equal((await s.send('SchemaDesk', { type: 'BROKEN' }))[0], 500)
  })

  it('answers a retried refusal the same way, by asking the schema again', async () => {
    const s = session(await boot())
    const before = calls.n
    const first = await s.send('SchemaDesk', { type: 'REGISTER', name: 7, seats: 1 }, 'retry-1')
    const second = await s.send('SchemaDesk', { type: 'REGISTER', name: 7, seats: 1 }, 'retry-1')
    assert.equal(first[0], 422)
    assert.deepStrictEqual(second, first)
    // Nothing was recorded for the first: the second was computed.
    assert.equal(calls.n, before + 2)
  })
})

describe('the /__events envelope, checked by hand', () => {
  const cases: Array<[string, unknown, RegExp]> = [
    ['a body that is not JSON', '{nope', /not JSON/],
    ['a body that is an array', [], /not a JSON object/],
    ['a machine that is not a string', { machine: 5, event: { type: 'X' } }, /"machine"/],
    ['no event', { machine: 'SchemaDesk' }, /"event" must be an object/],
    [
      'an event that is an array',
      { machine: 'SchemaDesk', event: [] },
      /"event" must be an object/,
    ],
    [
      'an event type that is not a string',
      { machine: 'SchemaDesk', event: { type: 5 } },
      /"event.type"/,
    ],
    [
      'an empty eventId',
      { machine: 'SchemaDesk', event: { type: 'CLOSE' }, eventId: '' },
      /"eventId"/,
    ],
    [
      'an eventId over 128 characters',
      { machine: 'SchemaDesk', event: { type: 'CLOSE' }, eventId: 'x'.repeat(129) },
      /"eventId"/,
    ],
    [
      'an eventId that is not a string',
      { machine: 'SchemaDesk', event: { type: 'CLOSE' }, eventId: 5 },
      /"eventId"/,
    ],
  ]
  for (const [name, body, detail] of cases) {
    it(`${name}: 400 with a sentence naming the field`, async () => {
      const [status, json] = await session(await boot()).post(body)
      assert.equal(status, 400)
      assert.equal(json.error, 'invalid event payload')
      assert.match(json.detail, detail)
    })
  }

  it('accepts an eventId of 128 characters', async () => {
    const s = session(await boot())
    assert.equal((await s.send('SchemaDesk', { type: 'CLOSE' }, 'x'.repeat(128)))[0], 200)
  })
})

describe('an API route’s dispatch with a schema', () => {
  const register = async (
    app: StatorApp,
    cookie: string,
    body: unknown,
  ): Promise<[number, any]> => {
    const res = await app.fetch(
      new Request('http://localhost/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', Cookie: cookie },
        body: JSON.stringify(body),
      }),
    )
    return [res.status, await res.json()]
  }

  it('returns the refusal to the handler and does not send the machine the event', async () => {
    const app = await boot()
    const s = session(app)
    assert.deepStrictEqual(await register(app, s.cookie, { name: 'Ada', seats: '3' }), [
      422,
      {
        committed: false,
        refusal: {
          code: 'invalid',
          source: 'schema',
          issues: [{ path: ['seats'], message: 'Expected a number.' }],
        },
      },
    ])
    assert.equal(await s.log('desk'), 'empty')
  })

  it('sends the machine the schema’s output', async () => {
    const app = await boot()
    const s = session(app)
    assert.deepStrictEqual(await register(app, s.cookie, { name: 'Ada', seats: 3, admin: true }), [
      200,
      { committed: true },
    ])
    assert.equal(await s.log('desk'), 'REGISTER name,seats,type Ada 3')
  })
})

describe('dispatchToApp with a schema', () => {
  const logOf = (app: StatorApp): string[] =>
    (app.store.appInstance('SchemaLedger')!.actor.getSnapshot().context as { log: string[] }).log

  it('validates a serverOnly(schema) event: a webhook body is outside data', async () => {
    const app = await boot()
    assert.deepStrictEqual(
      await app.dispatchToApp(Ledger, { type: 'PAYMENT', id: 'p1', at: 'never' }),
      {
        committed: false,
        refusal: {
          code: 'invalid',
          source: 'schema',
          issues: [{ path: ['at'], message: 'Expected a date.' }],
        },
      },
    )
    assert.deepStrictEqual(logOf(app), [])
    assert.deepStrictEqual(
      await app.dispatchToApp(Ledger, { type: 'PAYMENT', id: 'p1', at: '2026-01-01' }),
      { committed: true },
    )
    assert.deepStrictEqual(logOf(app), ['PAYMENT p1 true'])
  })

  it('passes a serverOnly<T>() event through as given', async () => {
    const app = await boot()
    const before = calls.n
    await app.dispatchToApp(Ledger, { type: 'NOTED', note: () => 1 })
    assert.deepStrictEqual(logOf(app), ['NOTED function'])
    assert.equal(calls.n, before)
  })

  it('does not run a schema again on an effect’s completion or a timer’s event', async () => {
    const app = await boot()
    const before = calls.n
    // LOAD has no payload; its effect completes with LOADED and the state it
    // enters arms a timer that sends TICKED. Both carry a Date, which the
    // schema of each would refuse: it takes a string.
    await app.dispatchToApp(Ledger, { type: 'LOAD' })
    for (let i = 0; i < 100 && logOf(app).length < 2; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    assert.deepStrictEqual([...logOf(app)].sort(), ['LOADED true', 'TICKED true'])
    assert.equal(calls.n, before)
  })
})

describe('validateEvent', () => {
  it('throws for an event the map does not declare', async () => {
    // Definition already refuses a chart that names an undeclared event, so
    // this is reached only by an event no handler names: a def built by hand.
    await assert.rejects(
      validateEvent(Desk, { type: 'NOWHERE' }),
      /machine "SchemaDesk" was sent "NOWHERE", which its events\(\) map does not declare/,
    )
  })

  it('does not treat an inherited key as a declared event', async () => {
    await assert.rejects(validateEvent(Desk, { type: 'toString' }), /does not declare/)
  })
})

describe('the unvalidated send', () => {
  it('is not part of the public server surface', async () => {
    const server = await import('../src/server/index.ts')
    const runtime = await import('../src/server/runtime.ts')
    assert.equal('sendToApp' in server, false)
    assert.equal('sendToApp' in runtime, false)
  })
})

// A refusal says what refused, so one written by hand names it.
const byHand: Refusal = { source: 'guard', code: 'full' }
// @ts-expect-error a refusal with no source
const sourceless: Refusal = { code: 'full' }
void [byHand, sourceless]

// A door is typed by what a schema accepts.
void (async (app: StatorApp) => {
  await app.dispatchToApp(Ledger, { type: 'PAYMENT', id: 'p', at: '2026-01-01' })
  // @ts-expect-error — the schema's output, where its input is wanted
  await app.dispatchToApp(Ledger, { type: 'PAYMENT', id: 'p', at: new Date() })
  const result = await app.dispatchToApp(Ledger, { type: 'LOAD' })
  // A schema refusal's code is part of the result's vocabulary.
  if (result.refusal?.source === 'schema') void (result.refusal.code satisfies string)
  void Desk
})

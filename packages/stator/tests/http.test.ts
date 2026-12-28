import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'
import { httpLog } from '../src/server/http.ts'
import { sidCookie } from './helpers/session-cookie.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures')

describe('HTTP layer', () => {
  it('renders a route on GET and patches a slot on POST /__events', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })

    const getResponse = await app.fetch(new Request('http://localhost/'))
    assert.equal(getResponse.status, 200)
    const html = await getResponse.text()
    assert.ok(html.includes('Counter'))
    assert.ok(html.includes('<span data-slot="s0">count is 0</span>'))
    assert.ok(html.includes('data-event-click='))

    const setCookie = getResponse.headers.get('set-cookie')
    assert.ok(setCookie)
    const sessionCookie = setCookie!.split(';')[0]!

    const postResponse = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          machine: 'CounterMachine',
          event: { type: 'INCREMENT' },
        }),
      }),
    )
    assert.equal(postResponse.status, 200)
    const json = (await postResponse.json()) as {
      patches: Array<{
        target: { kind: string; id: string }
        op: string
        value?: string
        name?: string
      }>
    }
    assert.deepStrictEqual(json.patches, [
      { target: { kind: 'slot', id: 's0' }, op: 'text', value: 'count is 1' },
    ])
  })

  it('dispatches to a machine via its imported def (typed, no magic string)', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })

    // Establish a session.
    const getResponse = await app.fetch(new Request('http://localhost/'))
    const cookie = getResponse.headers.get('set-cookie')!.split(';')[0]!

    // POST /submit → handler calls dispatch(CounterMachine, { type: 'INCREMENT' }).
    const post = await app.fetch(
      new Request('http://localhost/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({}),
      }),
    )
    assert.equal(post.status, 200)

    // The dispatch persisted the touched machine: a fresh GET shows count 1.
    const after = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    const html = await after.text()
    assert.ok(html.includes('<span data-slot="s0">count is 1</span>'))
  })

  it('auto-injects the client runtime once, before </body>', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })
    // /plain renders a full document with no hand-written runtime tag.
    const res = await app.fetch(new Request('http://localhost/plain'))
    const html = await res.text()
    const tags = html.match(/<script src="\/static\/client\.js">/g) ?? []
    assert.equal(tags.length, 1)
    assert.ok(html.includes('<script src="/static/client.js"></script></body>'))
  })

  it('does not double-inject when the document already references the runtime', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })
    // / (index.ts) still hand-includes the tag; the guard must not add a second.
    const res = await app.fetch(new Request('http://localhost/'))
    const html = await res.text()
    const tags = html.match(/\/static\/client\.js/g) ?? []
    assert.equal(tags.length, 1)
  })

  it('does not inject or serve the dev inspector in production', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })
    const html = await (await app.fetch(new Request('http://localhost/plain'))).text()
    assert.ok(!html.includes('/@stator/inspector.js'))
    const asset = await app.fetch(new Request('http://localhost/@stator/inspector.js'))
    assert.equal(asset.status, 404)
  })

  it('rejects unknown machines with 404', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })

    const getResponse = await app.fetch(new Request('http://localhost/'))
    const cookie = getResponse.headers.get('set-cookie')!.split(';')[0]!

    const post = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /',
          Cookie: cookie,
        },
        body: JSON.stringify({ machine: 'NopeMachine', event: { type: 'X' } }),
      }),
    )
    assert.equal(post.status, 404)
  })

  it('rejects POST without route header', async () => {
    const app = await createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
    })
    const post = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machine: 'CounterMachine',
          event: { type: 'INCREMENT' },
        }),
      }),
    )
    assert.equal(post.status, 400)
  })
})

/**
 * Refused-dispatch reasons on `/__events`: a guard that calls `refuse()`
 * answers 422 with the envelope and the reason; every other answer keeps the
 * status and body it had before refusals existed.
 */
describe('/__events statuses with refusals', () => {
  const root = resolve(fixtures, 'refusals')
  let app: Awaited<ReturnType<typeof createApp>>
  const cookie = sidCookie(crypto.randomUUID())

  before(async () => {
    app = await createApp({
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
      middlewareFile: resolve(root, 'middleware.ts'),
      events: { maxBytes: 1024 },
    })
  })

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /desk',
          Cookie: cookie,
          ...headers,
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    )
  const register = (email: string, headers?: Record<string, string>) =>
    post({ machine: 'DeskMachine', event: { type: 'REGISTER', email } }, headers)

  it('a refusal is a 422 carrying the envelope and the reason', async () => {
    const res = await register('dup@x')
    assert.equal(res.status, 422)
    assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
    assert.deepStrictEqual(await res.json(), {
      patches: [],
      directives: [],
      committed: false,
      refusal: {
        code: 'duplicate',
        source: 'guard',
        issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
      },
    })
  })

  it('a guard that returns false with no reason is a 200, byte-identical to 3.0.3', async () => {
    const res = await register('quiet@x')
    assert.equal(res.status, 200)
    assert.equal(await res.text(), '{"patches":[],"directives":[],"committed":false}')
  })

  it('a committed event is a 200 with no refusal key', async () => {
    const res = await register('a@x')
    assert.equal(res.status, 200)
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.committed, true)
    assert.equal('refusal' in body, false)
  })

  it('a subscriber that refuses with a reason does not reach the origin’s caller', async () => {
    // RosterMachine refuses every `registered` delivery with a reason.
    const res = await register('b@x')
    assert.equal(res.status, 200)
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.committed, true)
    assert.equal('refusal' in body, false)
    const roster = app.store.appInstance('RosterMachine')!.actor.getSnapshot() as {
      context: { noted: number }
    }
    assert.equal(roster.context.noted, 0)
  })

  it('a 422 from /__events logs at debug; other 4xx still warn', async (t) => {
    const warned: unknown[] = []
    const debugged: unknown[] = []
    t.mock.method(httpLog, 'warn', (obj: unknown) => void warned.push(obj))
    t.mock.method(httpLog, 'debug', (obj: unknown) => void debugged.push(obj))
    assert.equal((await register('dup@x')).status, 422)
    assert.equal(warned.length, 0)
    assert.ok(debugged.some((o) => (o as { status?: number }).status === 422))
    assert.equal((await post({ machine: 'GhostMachine', event: { type: 'X' } })).status, 404)
    assert.ok(warned.some((o) => (o as { status?: number }).status === 404))
  })

  // Every row of the status table that exists today, with its body. None of
  // these reaches a guard, so none carries a refusal, though the events below
  // would be refused with a reason if they did.
  const rows: [string, () => Response | Promise<Response>, number, unknown][] = [
    [
      'middleware would redirect',
      () => register('dup@x', { 'X-Stator-Route': 'GET /members' }),
      200,
      { patches: [], directives: [{ type: 'navigate', to: '/desk' }], committed: false },
    ],
    [
      'no X-Stator-Route',
      () => register('dup@x', { 'X-Stator-Route': '' }),
      400,
      { error: 'missing X-Stator-Route header' },
    ],
    [
      'malformed route key',
      () => register('dup@x', { 'X-Stator-Route': 'nope' }),
      400,
      { error: 'malformed route key "nope"' },
    ],
    [
      'a reserved type',
      () => post({ machine: 'DeskMachine', event: { type: '@init' } }),
      400,
      { error: 'event type "@init" is reserved' },
    ],
    [
      'a type the chart does not handle',
      () => post({ machine: 'DeskMachine', event: { type: 'NOPE' } }),
      400,
      { error: 'machine "DeskMachine" handles no event "NOPE"' },
    ],
    [
      'unknown route',
      () => register('dup@x', { 'X-Stator-Route': 'GET /nowhere' }),
      404,
      { error: 'unknown route "GET /nowhere"' },
    ],
    [
      'unknown machine',
      () => post({ machine: 'GhostMachine', event: { type: 'REGISTER' } }),
      404,
      { error: 'unknown machine "GhostMachine"' },
    ],
    [
      'an app machine',
      () => post({ machine: 'RosterMachine', event: { type: 'NOTE' } }),
      403,
      {
        error:
          'app machine "RosterMachine" does not take events from the browser: send to a session machine and forward with an emit the app machine subscribes to',
      },
    ],
    [
      'a serverOnly event',
      () => post({ machine: 'DeskMachine', event: { type: 'AUDIT_OK' } }),
      403,
      { error: 'event type "AUDIT_OK" is server-only' },
    ],
    [
      'an unoffered event',
      () => post({ machine: 'DeskMachine', event: { type: 'PROBE' } }),
      403,
      { error: 'route "GET /desk" offers no event "PROBE"' },
    ],
    [
      'middleware refuses the caller',
      () => register('dup@x', { 'X-Stator-Route': 'GET /staff' }),
      401,
      { error: 'not admitted to this route' },
    ],
    [
      'over events.maxBytes',
      () => register('x'.repeat(2000)),
      413,
      { error: 'event body exceeds 1024 bytes' },
    ],
    [
      'cross-site',
      () => register('dup@x', { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }),
      403,
      { error: 'cross-site request blocked' },
    ],
  ]
  for (const [name, send, status, body] of rows) {
    it(`${name}: ${status}, unchanged`, async () => {
      const res = await send()
      assert.equal(res.status, status)
      assert.deepStrictEqual(await res.json(), body)
    })
  }

  it('a body that is not JSON: 400 with a detail', async () => {
    const res = await post('{')
    assert.equal(res.status, 400)
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.error, 'invalid event payload')
    assert.equal(typeof body.detail, 'string')
    assert.equal('refusal' in body, false)
  })

  it('a guard that throws: 500, not JSON', async (t) => {
    t.mock.method(console, 'error', () => {})
    const res = await post({ machine: 'DeskMachine', event: { type: 'BOOM' } })
    assert.equal(res.status, 500)
    assert.equal(await res.text(), 'Internal Server Error')
  })
})

describe('API-route dispatch result', () => {
  it('returns the refusal beside committed: false, and only then', async () => {
    const root = resolve(fixtures, 'refusals')
    const app = await createApp({
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
    })
    const cookie = sidCookie(crypto.randomUUID())
    const send = async (email: string) => {
      const res = await app.fetch(
        new Request('http://localhost/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: cookie,
            Origin: 'http://localhost',
          },
          body: JSON.stringify({ email }),
        }),
      )
      return [res.status, await res.json()]
    }
    assert.deepStrictEqual(await send('dup@x'), [
      422,
      {
        committed: false,
        refusal: {
          code: 'duplicate',
          source: 'guard',
          issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
        },
      },
    ])
    assert.deepStrictEqual(await send('quiet@x'), [200, { committed: false }])
    assert.deepStrictEqual(await send('a@x'), [200, { committed: true }])
  })
})

import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { defineApiRoute } from '../src/server/routing.ts'
import { calls } from './fixtures/body-schema/calls.ts'

/**
 * A command route's `body` schema: the body is read as JSON or as a form and
 * checked before the handler runs. A body that fails is answered 422 in the
 * shape `/__events` refuses with, one that cannot be read is a 400, and one
 * of another content type is a 415.
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, 'fixtures/body-schema')

const boot = (): Promise<StatorApp> =>
  createApp({ machinesDir: resolve(root, 'machines'), routesDir: resolve(root, 'routes') })

const post = (app: StatorApp, path: string, body: BodyInit, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`http://localhost${path}`, { method: 'POST', body, headers }))

const json = (value: unknown) => JSON.stringify(value)
const asJson = { 'content-type': 'application/json' }

describe('command route body schema', () => {
  beforeEach(() => {
    calls.handler = 0
  })

  it('a JSON body that passes reaches the handler as the schema output', async () => {
    const app = await boot()
    const res = await post(app, '/signup', json({ name: 'Ada', age: 36, extra: true }), asJson)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { body: { name: 'Ada', age: 36 } })
  })

  it('a form body is checked as an object of its fields', async () => {
    const app = await boot()
    const res = await post(app, '/signup', new URLSearchParams({ name: 'Ada', age: '36' }))
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { body: { name: 'Ada', age: 36 } })
  })

  it('a multipart form is read the same way', async () => {
    const app = await boot()
    const form = new FormData()
    form.set('name', 'Ada')
    form.set('age', '36')
    const res = await post(app, '/signup', form)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { body: { name: 'Ada', age: 36 } })
  })

  it('a form name sent more than once is a list, and one sent once is its value', async () => {
    const app = await boot()
    const body = new URLSearchParams([
      ['tag', 'a'],
      ['tag', 'b'],
      ['title', 't'],
    ])
    const res = await post(app, '/tags', body)
    assert.deepEqual(await res.json(), { body: { tag: ['a', 'b'], title: 't' } })
  })

  it('a body that fails is a 422 with the refusal, and the handler does not run', async () => {
    const app = await boot()
    const res = await post(app, '/signup', json({ name: 7, age: null }), asJson)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), {
      patches: [],
      directives: [],
      committed: false,
      refusal: {
        code: 'invalid',
        source: 'schema',
        issues: [
          { path: ['name'], message: 'Expected a string.' },
          { path: ['age'], message: 'Expected a number.' },
        ],
      },
    })
    assert.equal(calls.handler, 0)
  })

  it('JSON that does not parse is a 400', async () => {
    const app = await boot()
    const res = await post(app, '/signup', '{"name":', asJson)
    assert.equal(res.status, 400)
    assert.deepEqual(await res.json(), { error: 'could not read the body as JSON' })
    assert.equal(calls.handler, 0)
  })

  it('a body that is neither JSON nor a form is a 415', async () => {
    const app = await boot()
    const res = await post(app, '/signup', 'name=Ada', { 'content-type': 'text/plain' })
    assert.equal(res.status, 415)
    assert.deepEqual(await res.json(), { error: 'expected a JSON or form body' })
    assert.equal(calls.handler, 0)
  })

  it('a refusal the handler passes on is a 422 in the same shape, with the source it had', async () => {
    const app = await boot()
    const res = await post(app, '/taken', json({}), asJson)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), {
      patches: [],
      directives: [],
      committed: false,
      refusal: {
        code: 'taken',
        source: 'guard',
        issues: [{ path: ['email'], message: 'Already in use.' }],
      },
    })
  })

  it('a refusal the handler wrote itself goes out with the route as its source', async () => {
    const app = await boot()
    const res = await post(app, '/own-refusal', json({}), asJson)
    assert.equal(res.status, 422)
    assert.deepEqual(await res.json(), {
      patches: [],
      directives: [],
      committed: false,
      refusal: { code: 'not-signed-in', message: 'Sign in first.', source: 'route' },
    })
  })

  it('a body over the route limit is still a 413', async () => {
    const app = await boot()
    const res = await post(app, '/tags', json({ pad: 'x'.repeat(200) }), {
      ...asJson,
      'content-length': '212',
    })
    assert.equal(res.status, 413)
  })

  it('json() answers from the body that was read', async () => {
    const app = await boot()
    const res = await post(app, '/signup', json({ name: 'Ada', age: 36, extra: true }), {
      ...asJson,
      'x-read-again': 'json',
    })
    assert.deepEqual(await res.json(), {
      body: { name: 'Ada', age: 36 },
      json: { name: 'Ada', age: 36, extra: true },
    })
  })

  it('a reader that needs the bytes again says to use request.body', async () => {
    const app = await boot()
    const res = await post(app, '/signup', json({ name: 'Ada', age: 36 }), {
      ...asJson,
      'x-read-again': 'text',
    })
    assert.equal(res.status, 500)
  })

  it('a body that is not a Standard Schema is refused where the route is defined', () => {
    assert.throws(
      () => defineApiRoute({ body: { name: 'string' } as never, handler: () => new Response() }),
      /body must be a Standard Schema/,
    )
  })
})

describe('command route body schema: the request log', () => {
  it('a 422 from the schema logs at debug, as a refusal from /__events does', async (t) => {
    const app = await boot()
    const { httpLog } = await import('../src/server/http.ts')
    const warned: unknown[] = []
    const debugged: Array<{ status?: number }> = []
    t.mock.method(httpLog, 'warn', (obj: unknown) => warned.push(obj))
    t.mock.method(httpLog, 'debug', (obj: { status?: number }) => debugged.push(obj))

    const refusedRes = await post(app, '/signup', json({ name: 7, age: null }), asJson)
    assert.equal(refusedRes.status, 422)
    assert.deepEqual(warned, [])
    assert.ok(debugged.some((line) => line.status === 422))

    const unsupported = await post(app, '/signup', 'x', { 'content-type': 'text/plain' })
    assert.equal(unsupported.status, 415)
    assert.equal(warned.length, 1)
  })
})

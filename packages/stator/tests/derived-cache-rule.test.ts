import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'

/**
 * The derived `Cache-Control` rule, one function for pages and data routes:
 * a `Cache-Control` already on the response (middleware or handler) is kept,
 * a request carrying `Authorization` gets none, and a redirect gets none.
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, 'fixtures/derived-cache-rule')
const DERIVED = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300'

let app: StatorApp

before(async () => {
  app = await createApp({
    machinesDir: resolve(here, 'fixtures/machines'),
    routesDir: resolve(root, 'routes'),
    middlewareFile: resolve(root, 'middleware.ts'),
  })
})

const get = (path: string, headers: Record<string, string> = {}) =>
  app.fetch(new Request(`http://localhost${path}`, { headers }))

const kinds: [string, string][] = [
  ['page', ''],
  ['data route', '.json'],
]

for (const [kind, ext] of kinds) {
  describe(`derived Cache-Control on a ${kind}`, () => {
    it('an anonymous read is still marked with the defaults', async () => {
      const res = await get(`/plain${ext}`)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), DERIVED)
    })

    it('a middleware-set no-store survives', async () => {
      const res = await get(`/mw-no-store${ext}`)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'private, no-store')
    })

    it('a handler-set Cache-Control survives', async () => {
      const res = await get(`/hand-set${ext}`)
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), 'public, max-age=5')
    })

    it('a request carrying Authorization gets no derived header', async () => {
      const res = await get(`/plain${ext}`, { Authorization: 'Bearer t0k3n' })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('cache-control'), null)
    })

    it('an empty Authorization header still counts', async () => {
      const res = await get(`/plain${ext}`, { Authorization: '' })
      assert.equal(res.headers.get('cache-control'), null)
    })

    it('a redirect is not marked', async () => {
      const res = await get(`/redirect${ext}`)
      assert.equal(res.status, 302)
      assert.ok(res.headers.get('location'))
      assert.equal(res.headers.get('cache-control'), null)
    })
  })
}

describe('derived Cache-Control on a data route 304', () => {
  it('a revalidation is still marked', async () => {
    const first = await get('/plain.json')
    const etag = first.headers.get('etag')!
    const res = await get('/plain.json', { 'if-none-match': etag })
    assert.equal(res.status, 304)
    assert.equal(res.headers.get('cache-control'), DERIVED)
  })

  it('a revalidation behind middleware no-store keeps no-store', async () => {
    const first = await get('/mw-no-store.json')
    const res = await get('/mw-no-store.json', { 'if-none-match': first.headers.get('etag')! })
    assert.equal(res.status, 304)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
  })

  it('a revalidation carrying Authorization is not marked', async () => {
    const first = await get('/plain.json')
    const res = await get('/plain.json', {
      'if-none-match': first.headers.get('etag')!,
      Authorization: 'Basic dTpw',
    })
    assert.equal(res.status, 304)
    assert.equal(res.headers.get('cache-control'), null)
  })
})

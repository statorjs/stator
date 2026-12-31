import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/index.ts'

/**
 * A command route gives a browser a session when its handler uses one, and
 * not before. A webhook, and a request refused before it does anything,
 * leave with no cookie.
 */

const fixture = resolve(fileURLToPath(import.meta.url), '../fixtures/command-route-session')
let app: StatorApp

before(async () => {
  app = await createApp({
    machinesDir: resolve(fixture, 'machines'),
    routesDir: resolve(fixture, 'routes'),
  })
})

const post = (path: string, cookie?: string) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: cookie ? { Cookie: cookie } : {},
    }),
  )
const cookiesOf = (res: Response) =>
  res.headers.getSetCookie().filter((c) => c.startsWith('stator_sid='))

describe('a command route and the session cookie', () => {
  it('sets none for a dispatch made as the system', async () => {
    const res = await post('/hook')
    assert.equal(await res.text(), 'ok')
    assert.deepEqual(cookiesOf(res), [])
  })

  it('sets none when the handler refuses without using the session', async () => {
    const res = await post('/refuse')
    assert.equal(res.status, 422)
    assert.deepEqual(cookiesOf(res), [])
  })

  it('sets none for a path that is no route', async () => {
    assert.deepEqual(cookiesOf(await post('/nowhere')), [])
  })

  it('sets one when the handler sets claims, and the claims are kept under it', async () => {
    const res = await post('/claim')
    const cookies = cookiesOf(res)
    assert.equal(cookies.length, 1)
    const sid = cookies[0]!.split(';')[0]!.slice('stator_sid='.length).split('.')[0]!
    assert.deepEqual(await app.store.persistence.get(sid, '__claims'), { userId: 7 })
  })

  it('sets one for a route that names a session machine', async () => {
    const res = await post('/note')
    assert.equal(cookiesOf(res).length, 1)
  })

  it('sets one when the handler sends an event for the person', async () => {
    const res = await post('/person')
    assert.equal(cookiesOf(res).length, 1)
  })

  it('sets none for a visitor who already has one', async () => {
    const first = await post('/note')
    const cookie = cookiesOf(first)[0]!.split(';')[0]!
    assert.deepEqual(cookiesOf(await post('/note', cookie)), [])
    assert.deepEqual(cookiesOf(await post('/hook', cookie)), [])
  })
})

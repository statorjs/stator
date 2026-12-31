import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'

/**
 * The session source announces `claimsChanged` whenever a request changes
 * who its session is, wherever in the request the claims were written.
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, 'fixtures/claims-changed')
const form = { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' }

let app: StatorApp | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

async function start(): Promise<void> {
  app = await createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    middlewareFile: resolve(here, 'fixtures/mw-claims-echo.ts'),
  })
}

const req = (path: string, init: RequestInit = {}) =>
  app!.fetch(new Request(`http://localhost${path}`, init))
const cookieOf = (res: Response) => res.headers.getSetCookie().at(-1)?.split(';')[0] ?? ''
const seen = () =>
  (
    app!.store.sharedInstance('RollMachine')!.actor.getSnapshot() as {
      context: { seen: unknown[] }
    }
  ).context.seen

describe('claimsChanged', () => {
  it('is announced when a route writes the claims, with the new ones', async () => {
    await start()
    const res = await req('/claims?as=ada', { method: 'POST', headers: form, body: '' })
    assert.deepEqual(seen(), ['ada'])

    await req('/claims', { method: 'POST', headers: { ...form, Cookie: cookieOf(res) }, body: '' })
    assert.deepEqual(seen(), ['ada', null])
  })

  it('is announced when a middleware writes them, on a request no route answers', async () => {
    await start()
    const set = (claims: unknown) => ({ 'x-set-claims': JSON.stringify(claims) })
    const res = await req('/nowhere', { headers: set({ userId: 'bo' }) })
    assert.deepEqual(seen(), ['bo'])

    // The same claims written again are no change.
    const cookie = cookieOf(res)
    await req('/nowhere', { headers: { ...set({ userId: 'bo' }), Cookie: cookie } })
    assert.deepEqual(seen(), ['bo'])

    await req('/nowhere', { headers: { 'x-clear-claims': '1', Cookie: cookie } })
    assert.deepEqual(seen(), ['bo', null])
  })

  it('is announced once when a middleware and a route both write them', async () => {
    await start()
    await req('/claims?as=cy', {
      method: 'POST',
      headers: { ...form, 'x-set-claims': JSON.stringify({ userId: 'mw' }) },
      body: '',
    })
    assert.deepEqual(seen(), ['cy'])
  })
})

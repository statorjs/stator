import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createActor } from '../src/engine/index.ts'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import Desk from './fixtures/guard-claims/machines/desk.ts'

/** A guard reads the claims of the session its machine belongs to. */

const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/guard-claims')
const form = { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let app: StatorApp | undefined
afterEach(async () => {
  await app?.close()
  app = undefined
})

async function start(): Promise<void> {
  app = await createApp({
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    events: { gate: 'off' },
  })
}

const req = (path: string, init: RequestInit = {}) =>
  app!.fetch(new Request(`http://localhost${path}`, init))

const cookieOf = (res: Response): string =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .at(-1)!

const setRole = (role: string, cookie?: string) =>
  req(`/claims?role=${role}`, {
    method: 'POST',
    headers: { ...form, ...(cookie ? { Cookie: cookie } : {}) },
    body: '',
  })

const send = async (type: string, cookie: string) => {
  const res = await req('/__events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost',
      'X-Stator-Route': 'GET /',
      Cookie: cookie,
    },
    body: JSON.stringify({ machine: 'DeskMachine', event: { type } }),
  })
  return (await res.json()) as { committed: boolean; refusal?: { code: string } }
}

/** The page's text, with the markup around each value taken out. */
const page = async (cookie: string) =>
  (await (await req('/', { headers: { Cookie: cookie } })).text()).replace(/<[^>]+>/g, '')

describe('claims in a guard: the engine', () => {
  it('hands the guard what the host gives, and undefined with no host', () => {
    const admin = createActor(Desk, { claims: () => ({ role: 'admin' }) })
    admin.start()
    assert.equal(admin.send({ type: 'SAVE' }).committed, true)

    const viewer = createActor(Desk, { claims: () => ({ role: 'viewer' }) })
    viewer.start()
    assert.equal(viewer.send({ type: 'SAVE' }).refusal?.code, 'forbidden')

    const none = createActor(Desk)
    none.start()
    assert.equal(none.send({ type: 'SAVE' }).refusal?.code, 'forbidden')
  })
})

describe('claims in a guard: a session machine', () => {
  it('refuses a visitor with no claims and one with the wrong role', async () => {
    await start()
    const cookie = cookieOf(await req('/'))
    assert.deepEqual((await send('SAVE', cookie)).refusal?.code, 'forbidden')
    await setRole('viewer', cookie)
    assert.deepEqual((await send('SAVE', cookie)).refusal?.code, 'forbidden')
    assert.match(await page(cookie), /saves 0/)
  })

  it('reads the claims as they stand at each send', async () => {
    await start()
    const cookie = cookieOf(await setRole('admin'))
    assert.equal((await send('SAVE', cookie)).committed, true)
    await setRole('viewer', cookie)
    assert.equal((await send('SAVE', cookie)).committed, false)
    assert.match(await page(cookie), /saves 1/)
  })

  it('reads claims a handler set earlier in the same request', async () => {
    await start()
    const res = await req('/promote', { method: 'POST', headers: form, body: '' })
    assert.match(await page(cookieOf(res)), /saves 1/)
  })

  it("reads the stored claims for an effect's completion", async () => {
    await start()
    const admin = cookieOf(await setRole('admin'))
    await send('EXPORT', admin)
    const viewer = cookieOf(await setRole('viewer'))
    await send('EXPORT', viewer)
    await sleep(50)
    assert.match(await page(admin), /exports 1/)
    assert.match(await page(viewer), /exports 0/)
  })
})

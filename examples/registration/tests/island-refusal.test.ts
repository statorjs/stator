import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type DeskMachine from '../machines/desk.ts'

/**
 * An island's side of a refusal: `dispatch()` posting to the real server, and
 * what it resolves with. The registration form no longer dispatches (it is
 * bound with `machine.submit`), and the inline seats editor still does. The browser is reduced to what
 * `dispatch()` touches (fetch, location, window events, one meta lookup), so
 * the answer is the server's 422 read by the shipped client transport. The
 * desk def is the `{ name }` stub the compiler hands an island.
 */

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp
let dispatch: typeof import('@statorjs/stator/client').dispatch
let sid = ''
const refusedEvents: CustomEvent[] = []
const errorEvents: CustomEvent[] = []
const Desk = { name: 'DeskMachine' } as typeof DeskMachine

before(async () => {
  const { createDevApp } = await import('@statorjs/stator/dev')
  app = await createDevApp({
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
    staticDir: resolve(here, '../static'),
  })
  sid = (await app.fetch(new Request('http://test/'))).headers.get('set-cookie')?.match(/stator_sid=([^;]+)/)?.[1] ?? ''
  assert.ok(sid)

  const win = new EventTarget()
  win.addEventListener('stator:dispatch-refused', (e) => refusedEvents.push(e as CustomEvent))
  win.addEventListener('stator:dispatch-error', (e) => errorEvents.push(e as CustomEvent))
  const g = globalThis as Record<string, unknown>
  g.window = win
  g.document = { querySelector: () => null }
  g.location = { pathname: '/', search: '' }
  // The page's own origin: relative URLs resolve against it and the session
  // cookie rides along, as `credentials: 'same-origin'` sends it.
  g.fetch = (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    headers.set('Cookie', `stator_sid=${sid}`)
    return app.fetch(new Request(new URL(input, 'http://test'), { ...init, headers }))
  }
  ;({ dispatch } = await import('@statorjs/stator/client'))
}, { timeout: 30_000 })

after(async () => {
  await app.close()
})

const ada = { name: 'Ada Lovelace', email: 'ada@lovelace.dev', seats: 2, ticket: 'general' } as const

describe("an island's dispatch() against the real desk", () => {
  it('a clean registration commits', async () => {
    const result = await dispatch(Desk, { type: 'REGISTER', ...ada })
    assert.equal(result.ok, true)
    assert.equal(result.committed, true)
    assert.equal(result.refusal, undefined)
    assert.equal(refusedEvents.length, 0)
  })

  it('a duplicate email resolves ok, not committed, with the issue under email', async () => {
    // The form is on the page only while the desk is `open`.
    await dispatch(Desk, { type: 'ANOTHER' })
    const result = await dispatch(Desk, { type: 'REGISTER', ...ada, name: 'Also Ada' })
    assert.deepStrictEqual(result, {
      ok: true,
      committed: false,
      patchCount: 0,
      refusal: {
        code: 'duplicate',
        source: 'guard',
        issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
      },
    })
    // The island's branch: the code is typed by the desk's `refusals:`.
    if (result.ok && !result.committed) assert.equal(result.refusal?.code === 'duplicate', true)
    const refused = refusedEvents.at(-1)
    assert.ok(refused)
    assert.equal(refused.detail.machine, 'DeskMachine')
    assert.equal(refused.detail.refusal.code, 'duplicate')
    assert.equal(errorEvents.length, 0, 'a refusal is not a dispatch error')
  })

  it('a shape-invalid party gets one issue per failing field', async () => {
    const result = await dispatch(Desk, { type: 'REGISTER', name: 'X', email: 'nope', seats: 0, ticket: 'general' })
    assert.equal(result.ok, true)
    assert.equal(result.committed, false)
    assert.equal(result.refusal?.code, 'invalid')
    assert.deepStrictEqual(
      result.refusal?.issues?.map((i) => i.path[0]),
      ['name', 'email', 'seats'],
    )
    assert.equal(errorEvents.length, 0)
  })
})

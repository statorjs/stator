import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { createApp, type StatorApp } from '../src/server/create-app.ts'

/**
 * A session's id is changed when it signs in, and the id it had is worth
 * nothing afterwards. Whoever still holds the old cookie must not be led to
 * the session by a later rotation, nor be able to end it.
 */

const here = resolve(new URL('.', import.meta.url).pathname)
let app: StatorApp

before(async () => {
  app = await createApp({
    machinesDir: resolve(here, 'fixtures/machines'),
    routesDir: resolve(here, 'fixtures/routes'),
    middlewareFile: resolve(here, 'fixtures/mw-claims-echo.ts'),
  })
})

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((c) => c.startsWith('stator_sid='))
    .at(-1)
    ?.split(';')[0]
const get = (cookie: string | undefined, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request('http://localhost/plain', {
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
    }),
  )

/** A visitor who signs in: the cookie from before, and the one from after. */
async function signIn(userId: number): Promise<{ old: string; now: string }> {
  const old = cookieOf(await get(undefined))!
  const res = await get(old, { 'x-set-claims': JSON.stringify({ userId }) })
  const now = cookieOf(res)!
  assert.notEqual(now, old, 'signing in moved the session to a new id')
  return { old, now }
}

describe('a cookie from before a sign-in', () => {
  it('is not led to the signed-in session by a rotation', async () => {
    const { old, now } = await signIn(7)

    const res = await get(old, { 'x-mw-rotate': '1' })
    const given = cookieOf(res)
    assert.notEqual(given, now, 'the old cookie is not handed the session')
    assert.equal(res.headers.get('x-claims'), null)
    assert.equal((await get(given)).headers.get('x-claims'), null)

    // The person who signed in is untouched.
    assert.equal((await get(now)).headers.get('x-claims'), JSON.stringify({ userId: 7 }))
  })

  it('cannot end the signed-in session', async () => {
    const { old, now } = await signIn(8)

    await get(old, { 'x-mw-clear-session': '1' })
    assert.equal((await get(now)).headers.get('x-claims'), JSON.stringify({ userId: 8 }))
  })
})

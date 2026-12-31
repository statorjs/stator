import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server/create-app.ts'
import { sidCookie } from './helpers/session-cookie.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures')

function boot() {
  return createApp({
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
    middlewareFile: resolve(fixtures, 'mw-claims-echo.ts'),
  })
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? ''

describe('session claims', () => {
  it('persists claims and loads them on a later request for the same session', async () => {
    const app = await boot()
    const r1 = await app.fetch(
      new Request('http://localhost/', {
        headers: { 'x-set-claims': JSON.stringify({ userId: 'u1' }) },
      }),
    )
    const cookie = cookieOf(r1)
    const r2 = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    assert.deepStrictEqual(JSON.parse(r2.headers.get('x-claims') ?? 'null'), { userId: 'u1' })
  })

  it('a fresh session has no claims', async () => {
    const app = await boot()
    const r = await app.fetch(new Request('http://localhost/'))
    assert.equal(r.headers.get('x-claims'), null)
  })

  it('clearClaims removes them for subsequent requests', async () => {
    const app = await boot()
    const r1 = await app.fetch(
      new Request('http://localhost/', {
        headers: { 'x-set-claims': JSON.stringify({ userId: 'u1' }) },
      }),
    )
    const cookie = cookieOf(r1)
    await app.fetch(
      new Request('http://localhost/', { headers: { Cookie: cookie, 'x-clear-claims': '1' } }),
    )
    const r3 = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    assert.equal(r3.headers.get('x-claims'), null)
  })

  const sidOf = (res: Response) => res.headers.get('set-cookie')?.match(/stator_sid=([^;]+)/)?.[1]

  it('a session that gains claims in middleware is given a new id, and keeps it after', async () => {
    const app = await boot()
    const anonymous = sidOf(await app.fetch(new Request('http://localhost/')))
    assert.ok(anonymous)
    const set = { 'x-set-claims': JSON.stringify({ userId: 'u1' }) }
    const r1 = await app.fetch(
      new Request('http://localhost/', { headers: { Cookie: sidCookie(anonymous), ...set } }),
    )
    const signedIn = sidOf(r1)
    assert.ok(signedIn && signedIn !== anonymous, 'it kept the id it had before it was anyone')
    const under = async (sid: string) =>
      (
        await app.fetch(new Request('http://localhost/', { headers: { Cookie: sidCookie(sid) } }))
      ).headers.get('x-claims')
    assert.deepStrictEqual(JSON.parse((await under(signedIn)) ?? 'null'), { userId: 'u1' })
    assert.equal(await under(anonymous), null)

    // The same claims written again on every request move nothing.
    const r2 = await app.fetch(
      new Request('http://localhost/', { headers: { Cookie: sidCookie(signedIn), ...set } }),
    )
    assert.equal(sidOf(r2), undefined)
  })

  it('claims set in a handler survive a same-request rotateSession (persist to the new id)', async () => {
    const app = await boot()
    // Establish the session first, so the login POST emits ONE cookie (rotation)
    // rather than two (fresh-session + rotation).
    const sidA = sidOf(await app.fetch(new Request('http://localhost/')))
    // POST sets claims then rotates — the login shape. Claims must land under
    // the NEW id, not the one being abandoned.
    const r1 = await app.fetch(
      new Request('http://localhost/claims-rotate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'http://localhost',
          Cookie: sidCookie(sidA),
        },
        body: new URLSearchParams(),
      }),
    )
    const rotatedSid = sidOf(r1)
    assert.notEqual(rotatedSid, sidA)
    assert.ok(rotatedSid)
    const r2 = await app.fetch(
      new Request('http://localhost/', { headers: { Cookie: sidCookie(rotatedSid) } }),
    )
    assert.deepStrictEqual(JSON.parse(r2.headers.get('x-claims') ?? 'null'), { userId: 'u1' })
  })

  it('middleware clearSession destroys the session immediately — claims are gone', async () => {
    const app = await boot()
    const r1 = await app.fetch(
      new Request('http://localhost/', {
        headers: { 'x-set-claims': JSON.stringify({ userId: 'u1' }) },
      }),
    )
    const cookie = cookieOf(r1)
    // Middleware clears the session this request → a fresh anonymous id issues.
    const r2 = await app.fetch(
      new Request('http://localhost/', {
        headers: { Cookie: cookie, 'x-mw-clear-session': '1' },
      }),
    )
    const freshSid = sidOf(r2)
    assert.ok(freshSid)
    assert.notEqual(sidCookie(freshSid), cookie)
    // The fresh id carries no claims, and the old id was deleted.
    assert.equal(r2.headers.get('x-claims'), null)
    const r3 = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    assert.equal(r3.headers.get('x-claims'), null)
  })
})

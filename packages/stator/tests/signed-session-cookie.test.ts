import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { InMemoryStore } from '../src/server/store.ts'

/**
 * With a secret configured the session cookie carries a signature, and the
 * server takes only an id it signed. A client cannot make up a session id.
 */

const here = resolve(new URL('.', import.meta.url).pathname)
const fixtures = resolve(here, 'fixtures')
const SECRET = 'a-long-test-secret-that-is-not-used-anywhere-else'
const MADE_UP = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d'

const boot = (opts: { secret?: string; session?: InMemoryStore } = {}): Promise<StatorApp> =>
  createApp({
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
    ...(opts.secret ? { secret: opts.secret } : {}),
    ...(opts.session ? { persistence: { session: opts.session } } : {}),
  })

/** A request that establishes a session, and the session cookie it answers with. */
async function touch(app: StatorApp, cookie?: string): Promise<string | undefined> {
  const res = await app.fetch(
    new Request('http://localhost/cookie-echo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html',
        Origin: 'http://localhost',
        ...(cookie ? { Cookie: `stator_sid=${cookie}` } : {}),
      },
      body: new URLSearchParams(),
    }),
  )
  const set = res.headers.getSetCookie().find((c) => c.startsWith('stator_sid='))
  return set?.slice('stator_sid='.length).split(';')[0]
}

const sign = (sid: string, secret: string) =>
  `${sid}.${createHmac('sha256', secret).update(sid).digest('base64url')}`

describe('a signed session cookie', () => {
  it('is issued with a signature, and is taken back as the same session', async () => {
    const app = await boot({ secret: SECRET })
    const issued = await touch(app)
    assert.match(issued ?? '', /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/)
    assert.equal(
      await touch(app, issued),
      undefined,
      'a session that is resumed is not issued again',
    )
  })

  it('does not take an id a client made up', async () => {
    const app = await boot({ secret: SECRET })
    const issued = await touch(app, MADE_UP)
    assert.ok(issued, 'a fresh session is issued in its place')
    assert.ok(!issued.startsWith(MADE_UP))
  })

  it('does not take an id with a signature that does not verify', async () => {
    const app = await boot({ secret: SECRET })
    const real = (await touch(app)) as string
    const [sid, signature] = real.split('.') as [string, string]
    const flipped = signature.slice(0, -1) + (signature.endsWith('A') ? 'B' : 'A')
    for (const forged of [
      `${sid}.${flipped}`,
      `${MADE_UP}.${signature}`,
      `${sid}.`,
      sign(sid, 'another secret'),
    ]) {
      const issued = await touch(app, forged)
      assert.ok(issued && !issued.startsWith(sid), `${forged} was taken`)
    }
  })
})

describe('a session from before the app had a secret', () => {
  it('is kept, and its cookie is set again with a signature, when the store holds it', async () => {
    for (const held of ['__claims', 'CounterMachine']) {
      const session = new InMemoryStore()
      await session.set(MADE_UP, held, { n: 1 }, { ttlSeconds: 60 })
      const app = await boot({ secret: SECRET, session })
      assert.equal(await touch(app, MADE_UP), sign(MADE_UP, SECRET), held)
    }
  })

  it('is not kept when the store has never seen it', async () => {
    const session = new InMemoryStore()
    await session.set(
      '0a0b0c0d-1e0f-4a9b-8c7d-6e5f4a3b2c1d',
      '__claims',
      { n: 1 },
      { ttlSeconds: 60 },
    )
    const app = await boot({ secret: SECRET, session })
    const issued = await touch(app, MADE_UP)
    assert.ok(issued && !issued.startsWith(MADE_UP))
  })

  it('makes the response that adopts it private to that visitor', async () => {
    const session = new InMemoryStore()
    await session.set(MADE_UP, '__claims', { n: 1 }, { ttlSeconds: 60 })
    const app = await boot({ secret: SECRET, session })
    const res = await app.fetch(
      new Request('http://localhost/board', {
        headers: { Accept: 'text/html', Cookie: `stator_sid=${MADE_UP}` },
      }),
    )
    assert.ok(res.headers.getSetCookie().some((c) => c.startsWith(`stator_sid=${MADE_UP}.`)))
    assert.doesNotMatch(res.headers.get('cache-control') ?? '', /public/)
  })
})

describe('with no secret', () => {
  it('takes a well-formed id as it always has', async () => {
    const app = await boot()
    assert.equal(await touch(app, MADE_UP), undefined)
    assert.match((await touch(app)) ?? '', /^[0-9a-f-]{36}$/)
  })

  it('still reads the id out of a cookie that was signed earlier', async () => {
    const app = await boot()
    assert.equal(await touch(app, sign(MADE_UP, SECRET)), undefined)
  })
})

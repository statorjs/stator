import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { record, replayFor } from '../src/server/event-dedupe.ts'
import { sidCookie } from './helpers/session-cookie.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures')

async function boot(): Promise<StatorApp> {
  return createApp({
    // These fixtures post events their pages do not render.
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
  })
}

async function cookieFor(_app: StatorApp, _path: string): Promise<string> {
  // Lazy sessions: anonymous GETs set no cookie; tests mint their own sid.
  return sidCookie(crypto.randomUUID())
}

async function postIncrement(app: StatorApp, cookie: string, eventId?: string): Promise<Response> {
  return app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /',
        Cookie: cookie,
      },
      body: JSON.stringify({
        machine: 'CounterMachine',
        event: { type: 'INCREMENT' },
        ...(eventId ? { eventId } : {}),
      }),
    }),
  )
}

/** Open the SSE stream and return an accumulating reader (same harness shape
 *  as sse.test.ts — kept file-local per repo style). */
async function openSse(app: StatorApp, routeKey: string, cookie: string) {
  const abort = new AbortController()
  const res = await app.fetch(
    new Request(`http://localhost/__sse?route=${encodeURIComponent(routeKey)}`, {
      headers: { Cookie: cookie },
      signal: abort.signal,
    }),
  )
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const pump = (async () => {
    try {
      while (true) {
        const result = await reader.read()
        if (result.done) break
        buffer += decoder.decode(result.value, { stream: true })
      }
    } catch {
      // stream closed/aborted — fine
    }
  })()
  return {
    async readUntil(predicate: (text: string) => boolean, timeoutMs = 3000): Promise<string> {
      const deadline = Date.now() + timeoutMs
      while (!predicate(buffer) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      return buffer
    },
    close() {
      abort.abort()
      reader.cancel().catch(() => {})
      void pump
    },
  }
}

describe('/__events idempotency (eventId replay cache)', () => {
  it('replays a duplicate eventId byte-for-byte without re-committing', async () => {
    const app = await boot()
    const cookie = await cookieFor(app, '/')

    const first = await postIncrement(app, cookie, 'evt-1')
    assert.equal(first.status, 200)
    const firstBody = await first.text()
    assert.ok(firstBody.includes('count is 1'))

    const dup = await postIncrement(app, cookie, 'evt-1')
    assert.equal(dup.status, 200)
    assert.equal(await dup.text(), firstBody)

    // One commit total: a fresh render still shows 1.
    const page = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    assert.ok((await page.text()).includes('count is 1'))
  })

  it('commits twice when no eventId is sent (old behavior)', async () => {
    const app = await boot()
    const cookie = await cookieFor(app, '/')

    await postIncrement(app, cookie)
    await postIncrement(app, cookie)

    const page = await app.fetch(new Request('http://localhost/', { headers: { Cookie: cookie } }))
    assert.ok((await page.text()).includes('count is 2'))
  })

  it('does not fan out again on replay', async () => {
    const app = await boot()

    // Session A watches the live board; session B pings (bumps the board).
    const cookieA = await cookieFor(app, '/board')
    const sse = await openSse(app, 'GET /board', cookieA)
    try {
      await sse.readUntil((t) => t.includes(': open'))

      const cookieB = await cookieFor(app, '/ping')
      const ping = (eventId: string) =>
        app.fetch(
          new Request('http://localhost/__events', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Stator-Route': 'GET /ping',
              Cookie: cookieB,
            },
            body: JSON.stringify({ machine: 'PingMachine', event: { type: 'PING' }, eventId }),
          }),
        )

      assert.equal((await ping('ping-1')).status, 200)
      await sse.readUntil((t) => /"value":"1"/.test(t))

      // Duplicate: replayed, no second bump pushed to A.
      assert.equal((await ping('ping-1')).status, 200)

      // A THIRD genuine ping lands as 2 — the duplicate never became a bump
      // (had it, this would be 3).
      assert.equal((await ping('ping-2')).status, 200)
      const buffer = await sse.readUntil((t) => /"value":"2"/.test(t))
      assert.ok(buffer.includes('"value":"2"'))
      assert.ok(!buffer.includes('"value":"3"'))
    } finally {
      sse.close()
    }
  })

  it('evicts the oldest entry past the per-session bound', async () => {
    const app = await boot()
    const cookie = await cookieFor(app, '/')

    for (let i = 1; i <= 33; i++) {
      assert.equal((await postIncrement(app, cookie, `evt-${i}`)).status, 200)
    }
    // evt-1 was evicted on the 33rd insert — replaying it commits again.
    const replayed = await postIncrement(app, cookie, 'evt-1')
    assert.ok((await replayed.text()).includes('count is 34'))
  })

  it('rejects an oversized eventId', async () => {
    const app = await boot()
    const cookie = await cookieFor(app, '/')
    const res = await postIncrement(app, cookie, 'x'.repeat(129))
    assert.equal(res.status, 400)
  })
})

describe('/__events replay keeps the status', () => {
  const root = resolve(fixtures, 'refusals')
  const desk = (app: StatorApp, cookie: string, event: object, eventId: string) =>
    app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /desk',
          Cookie: cookie,
        },
        body: JSON.stringify({ machine: 'DeskMachine', event, eventId }),
      }),
    )

  it('a retried refused event replays the same body and a 422, without asking the guard again', async () => {
    const app = await createApp({
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
    })
    const cookie = sidCookie(crypto.randomUUID())
    const first = await desk(app, cookie, { type: 'REGISTER', email: 'dup@x' }, 'reg-1')
    assert.equal(first.status, 422)
    const firstBody = await first.text()
    assert.ok(firstBody.includes('"refusal"'))

    // The desk closes: asked again, REGISTER would be a bare 200.
    assert.equal((await desk(app, cookie, { type: 'CLOSE' }, 'close-1')).status, 200)

    const retry = await desk(app, cookie, { type: 'REGISTER', email: 'dup@x' }, 'reg-1')
    assert.equal(retry.status, 422)
    assert.match(retry.headers.get('content-type') ?? '', /^application\/json/)
    assert.equal(await retry.text(), firstBody)
  })

  it('a retried committed event still replays a 200', async () => {
    const app = await boot()
    const cookie = await cookieFor(app, '/')
    const first = await postIncrement(app, cookie, 'evt-ok')
    const firstBody = await first.text()
    const retry = await postIncrement(app, cookie, 'evt-ok')
    assert.equal(retry.status, 200)
    assert.equal(await retry.text(), firstBody)
  })

  it('an entry recorded without a status replays as 200', () => {
    const sid = crypto.randomUUID()
    record(sid, 'old-entry', '{"committed":true}')
    assert.deepStrictEqual(replayFor(sid, 'old-entry'), { body: '{"committed":true}', status: 200 })
    record(sid, 'refused', '{"committed":false}', 422)
    assert.deepStrictEqual(replayFor(sid, 'refused'), { body: '{"committed":false}', status: 422 })
  })
})

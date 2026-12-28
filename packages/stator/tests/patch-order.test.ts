import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import type { WireEnvelope } from '../src/wire/index.ts'
import { sidCookie } from './helpers/session-cookie.ts'

/**
 * What the server sends a live page is numbered, across both channels: the
 * event stream, and the answers to the page's own dispatches. Over real
 * `/__sse` and `/__events`.
 */

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures')
const ROUTE = 'GET /my-pings'

const boot = (): Promise<StatorApp> =>
  createApp({
    events: { gate: 'off' },
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
  })

/** The page's event stream, as the envelopes it has delivered so far. */
async function openStream(app: StatorApp, cookie: string, client: string) {
  const abort = new AbortController()
  const res = await app.fetch(
    new Request(`http://localhost/__sse?route=${encodeURIComponent(ROUTE)}&client=${client}`, {
      headers: { Cookie: cookie },
      signal: abort.signal,
    }),
  )
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  void (async () => {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
      }
    } catch {
      // closed
    }
  })()
  const envelopes = (): WireEnvelope[] =>
    [...buffer.matchAll(/^data: (.*)$/gm)]
      .map((m) => JSON.parse(m[1]!) as WireEnvelope & { ping?: boolean })
      .filter((e) => !e.ping)
  return {
    async take(count: number): Promise<WireEnvelope[]> {
      const deadline = Date.now() + 3000
      while (envelopes().length < count && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      return envelopes()
    },
    close() {
      abort.abort()
      reader.cancel().catch(() => {})
    },
  }
}

async function ping(app: StatorApp, cookie: string, client?: string, eventId?: string) {
  const res = await app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': ROUTE,
        Cookie: cookie,
        ...(client ? { 'X-Stator-Client': client } : {}),
      },
      body: JSON.stringify({
        machine: 'PingMachine',
        event: { type: 'PING' },
        ...(eventId ? { eventId } : {}),
      }),
    }),
  )
  assert.equal(res.status, 200)
  return (await res.json()) as WireEnvelope
}

const text = (e: WireEnvelope) => (e.patches?.[0] as { value?: string } | undefined)?.value

describe('one order across the event stream and dispatch answers', () => {
  it('a connection opens with message 0 of its own stream', async () => {
    const app = await boot()
    const cookie = sidCookie(crypto.randomUUID())
    const stream = await openStream(app, cookie, 'tab-a')
    try {
      const [open] = await stream.take(1)
      assert.ok(open, 'the connection sent an opening message')
      assert.equal(typeof open.stream, 'string')
      assert.equal(open.seq, 0)
    } finally {
      stream.close()
    }
  })

  it("the page's own answer and another tab's patch are numbered in the order they committed", async () => {
    const app = await boot()
    const cookie = sidCookie(crypto.randomUUID())
    const stream = await openStream(app, cookie, 'tab-a')
    try {
      const [open] = await stream.take(1)

      // This page's own event: the answer delivers the patch, and takes the
      // place the stream's message would have had.
      const own = await ping(app, cookie, 'tab-a')
      assert.equal(text(own), '1')
      assert.equal(own.stream, open!.stream)
      assert.equal(own.seq, 1)

      // Another tab of the same session: this page hears of it on the stream.
      const other = await ping(app, cookie, 'tab-b')
      assert.equal(other.stream, undefined, 'a page with no live connection gets no place')
      assert.equal(other.seq, undefined)

      const delivered = await stream.take(2)
      assert.equal(delivered.length, 2, 'the answer was not also sent on the stream')
      assert.equal(text(delivered[1]!), '2')
      assert.equal(delivered[1]!.stream, open!.stream)
      assert.equal(delivered[1]!.seq, 2)
    } finally {
      stream.close()
    }
  })

  it('a replayed answer keeps its place', async () => {
    const app = await boot()
    const cookie = sidCookie(crypto.randomUUID())
    const stream = await openStream(app, cookie, 'tab-a')
    try {
      await stream.take(1)
      const first = await ping(app, cookie, 'tab-a', 'evt-1')
      const again = await ping(app, cookie, 'tab-a', 'evt-1')
      assert.deepEqual(again, first)
      assert.equal(first.seq, 1)
      // The replay took no new place: the next message is 2.
      await ping(app, cookie, 'tab-b')
      const delivered = await stream.take(2)
      assert.equal(delivered[1]!.seq, 2)
    } finally {
      stream.close()
    }
  })

  it('a page that is not live gets an answer with no place', async () => {
    const app = await boot()
    const cookie = sidCookie(crypto.randomUUID())
    const own = await ping(app, cookie, 'tab-a')
    assert.equal(own.committed, true)
    assert.equal(own.stream, undefined)
    assert.equal(own.seq, undefined)
  })
})

import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import type { PresenceEntry } from '../src/server/presence.ts'

/**
 * `presence.sessions()`: which sessions hold a live connection, on which
 * route pattern, with which params. Read through real `/__sse` streams, so
 * what is asserted is what the registry holds for a browser's connection.
 */

const fixture = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/presence')

let app: StatorApp | undefined
const open: Array<ReadableStreamDefaultReader<Uint8Array>> = []
afterEach(async () => {
  for (const reader of open.splice(0)) await reader.cancel().catch(() => {})
  await app?.close()
  app = undefined
  mock.restoreAll()
})

async function start(): Promise<number> {
  app = await createApp({
    machinesDir: resolve(fixture, 'machines'),
    routesDir: resolve(fixture, 'routes'),
  })
  const out = mock.method(process.stdout, 'write', () => true)
  const { port } = await app.listen(0)
  out.mock.restore()
  return port
}

/** Open a page's stream as one browser tab would. Returns the session cookie
 *  it holds, so a second tab can share the session, and a way to close it. */
async function connect(
  port: number,
  path: string,
  as: { cookie?: string; client: string },
): Promise<{ cookie: string; close(): Promise<void> }> {
  const res = await fetch(
    `http://localhost:${port}/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=${as.client}`,
    { headers: as.cookie ? { cookie: as.cookie } : {} },
  )
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  open.push(reader)
  // The first chunk is the initial sync: by then the connection is registered.
  await reader.read()
  const set = res.headers.get('set-cookie')
  return {
    cookie: as.cookie ?? set!.split(';')[0]!,
    close: async () => {
      await reader.cancel()
    },
  }
}

const sorted = (entries: PresenceEntry[]): PresenceEntry[] =>
  entries
    .map(({ route, params, connections }) => ({ route, params, connections }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

/** A closed stream leaves the registry when the server sees the abort. */
async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail('presence did not settle')
}

describe('presence.sessions()', () => {
  it('is empty with no live page', async () => {
    await start()
    assert.deepEqual(await app!.presence.sessions(), [])
  })

  it('names the route by its pattern, with the params of the page that is open', async () => {
    const port = await start()
    await connect(port, '/room/abc?sort=new', { client: 'a' })
    await connect(port, '/lobby', { client: 'b' })

    assert.deepEqual(sorted(await app!.presence.sessions()), [
      { route: '/lobby', params: {}, connections: 1 },
      { route: '/room/:id', params: { id: 'abc' }, connections: 1 },
    ])
  })

  it('counts two tabs of one session as one entry, and two sessions as two', async () => {
    const port = await start()
    const first = await connect(port, '/room/abc', { client: 'a' })
    // The same session in a second tab, with a different query string.
    await connect(port, '/room/abc?sort=new', { cookie: first.cookie, client: 'b' })
    await connect(port, '/room/abc', { client: 'c' })

    const entries = await app!.presence.sessions()
    assert.deepEqual(sorted(entries), [
      { route: '/room/:id', params: { id: 'abc' }, connections: 1 },
      { route: '/room/:id', params: { id: 'abc' }, connections: 2 },
    ])
    // One entry for each session, and nothing in one that names its session.
    assert.equal(entries.length, 2)
    assert.equal('sessionId' in (entries[0] as object), false)
  })

  it('filters by route pattern and by param values', async () => {
    const port = await start()
    await connect(port, '/room/abc', { client: 'a' })
    await connect(port, '/room/xyz', { client: 'b' })
    await connect(port, '/lobby', { client: 'c' })

    const presence = app!.presence
    assert.equal((await presence.sessions({ route: '/room/:id' })).length, 2)
    assert.deepEqual(
      sorted(await presence.sessions({ route: '/room/:id', params: { id: 'xyz' } })),
      [{ route: '/room/:id', params: { id: 'xyz' }, connections: 1 }],
    )
    assert.deepEqual(await presence.sessions({ params: { id: 'nope' } }), [])
    assert.deepEqual(await presence.sessions({ route: '/room/abc' }), [])
  })

  it('drops a session when its last connection closes, with nothing to reconcile', async () => {
    const port = await start()
    const first = await connect(port, '/room/abc', { client: 'a' })
    const second = await connect(port, '/room/abc', { cookie: first.cookie, client: 'b' })

    await first.close()
    await until(async () => (await app!.presence.sessions())[0]?.connections === 1)
    await second.close()
    await until(async () => (await app!.presence.sessions()).length === 0)
  })
})

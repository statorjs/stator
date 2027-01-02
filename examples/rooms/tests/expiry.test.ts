import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join as joinPath, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * What the room's list does when a visitor's session runs out while their
 * page is open. Sessions here last one second.
 */

process.env.ROOMS_FILE = joinPath(mkdtempSync(joinPath(tmpdir(), 'rooms-')), 'rooms.json')

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const open: AbortController[] = []

before(async () => {
  const { createDevApp } = await import('@statorjs/stator/dev')
  const config = {
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
    sessions: { ttlSeconds: 1 },
    realtime: { offlineAfterMs: 60 },
  }
  app = await createDevApp(config)
}, { timeout: 30_000 })

after(async () => {
  for (const conn of open) conn.abort()
  await app.close()
})

describe('a visitor whose session expires with the page open', () => {
  it('comes off the list: the session is announced as having left the page, then as ended', async () => {
    const made = await app.fetch(
      new Request('http://test/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ title: 'Friday' }),
      }),
    )
    const id = (await made.text()).match(/\/r\/([a-f0-9]{32})/)![1]!
    const cookie = made.headers.getSetCookie().at(-1)!.split(';')[0]!
    const route = `GET /r/${id}`
    const abort = new AbortController()
    open.push(abort)
    const sse = await app.fetch(
      new Request(
        `http://test/__sse?route=${encodeURIComponent(route)}&client=c1&pattern=${encodeURIComponent('/r/:id')}`,
        { headers: { Cookie: cookie }, signal: abort.signal },
      ),
    )
    sse.body!.getReader().read().catch(() => {})
    await sleep(20)
    await app.fetch(
      new Request('http://test/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': route, 'X-Stator-Pattern': '/r/:id', Cookie: cookie },
        body: JSON.stringify({ machine: 'Room', key: id, event: { type: 'GIVE_NAME', name: 'Ada' } }),
      }),
    )
    const listed = async () => (await (await app.fetch(new Request(`http://test/r/${id}`))).text()).split('class="here"')[1]!.split('</ul>')[0]!.includes('Ada')
    assert.equal(await listed(), true)
    await sleep(2500)
    assert.equal(await listed(), false)
  })
})

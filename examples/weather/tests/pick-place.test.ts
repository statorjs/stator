import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { after, before, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * The wire test: a browser searches, picks a result by its position, and the
 * place appears. It runs the real app in-process; the only stand-in is the
 * outbound `fetch`, so no request leaves the machine.
 */

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp

const GEOCODER = {
  results: [
    { name: 'Reykjavik', country: 'Iceland', country_code: 'IS', latitude: 64.13, longitude: -21.9, timezone: 'Atlantic/Reykjavik' },
  ],
}

before(async () => {
  mock.method(globalThis, 'fetch', async (url: string | URL | Request) =>
    String(url).includes('geocoding')
      ? Response.json(GEOCODER)
      : new Response('unavailable', { status: 503 }),
  )
  const { createDevApp } = await import('@statorjs/stator/dev')
  app = await createDevApp({
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
  })
}, { timeout: 30_000 })

after(async () => {
  await app.close()
  mock.restoreAll()
})

// The session cookie the first page answers with. The server signs it, and
// takes back only a session id it signed.
let cookie = ''
const session = async () => {
  if (!cookie) {
    const first = await app.fetch(new Request('http://test/'))
    cookie = first.headers.get('set-cookie')!.split(';')[0]!
  }
  return cookie
}
const get = async (path: string) =>
  app.fetch(new Request(`http://test${path}`, { headers: { Cookie: await session() }, redirect: 'manual' }))
// London, the first place on a new visitor's list.
const HOME = '/place/51.507_-0.128'
const REYKJAVIK = '/place/64.130_-21.900'
const page = async (path = HOME) => (await get(path)).text()
// `X-Stator-Route` names the page the event comes from.
const send = async (machine: string, event: object) =>
  app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET ${HOME}`,
        Cookie: await session(),
      },
      body: JSON.stringify({ machine, event }),
    }),
  )

describe('picking a search result', () => {
  it('adds the place the server found, named by its row', async () => {
    assert.ok(!(await page()).includes('Reykjavik'))
    await send('SearchMachine', { type: 'SEARCH', query: 'reyk' })
    // The geocoding effect reports back after the response; wait for its row.
    let html = ''
    for (let i = 0; i < 100 && !html.includes('search-result'); i++) {
      await new Promise((r) => setTimeout(r, 20))
      html = await page()
    }
    assert.ok(html.includes('search-result'), 'the result is listed')

    const res = await send('SearchMachine', { type: 'PICK', index: 0 })
    assert.equal(res.status, 200)
    // The place was added, and the page is sent to it.
    assert.match(await res.text(), /"type":"navigate","to":"\/place\/64\.130_-21\.900"/)
    html = await page(REYKJAVIK)
    assert.ok(html.includes('Reykjavik'), 'the place has its own page')
    assert.ok(!html.includes('search-result'), 'and the search is cleared')
    assert.ok((await page()).includes('Reykjavik'), 'and a header on every other')
  })

  it('sends the front door to the first place on the list', async () => {
    const res = await get('/')
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), HOME)
  })

  it('refuses a payload its schema does not admit, naming the field', async () => {
    for (const [machine, event, field] of [
      ['SearchMachine', { type: 'PICK', index: -1 }, 'index'],
      ['SearchMachine', { type: 'PICK', index: 0.5 }, 'index'],
      ['SearchMachine', { type: 'PICK', index: '0' }, 'index'],
      ['SettingsMachine', { type: 'SET_UNITS', units: 'nonsense' }, 'units'],
    ] as const) {
      const res = await send(machine, event)
      assert.equal(res.status, 422, JSON.stringify(event))
      const body = (await res.json()) as { refusal: { code: string; issues: { path: string[] }[] } }
      assert.equal(body.refusal.code, 'invalid')
      assert.deepStrictEqual(body.refusal.issues.map((i) => i.path), [[field]])
    }
  })

  it('refuses a place sent by the browser', async () => {
    const res = await send('WeatherMachine', {
      type: 'ADD_PLACE',
      place: { name: 'Nowhere', country: '', lat: 0, lon: 0, timezone: 'auto' },
    })
    assert.equal(res.status, 403)
    assert.ok(!(await page()).includes('Nowhere'))
  })
})

describe('a place in a URL', () => {
  it('is not found when the server was never given it, and nothing is fetched', async () => {
    const before = (globalThis.fetch as unknown as { mock: { callCount(): number } }).mock.callCount()
    assert.equal((await get('/place/10.000_10.000')).status, 404)
    assert.equal((await get('/place/not-a-place')).status, 404)
    const after = (globalThis.fetch as unknown as { mock: { callCount(): number } }).mock.callCount()
    assert.equal(after, before)
  })

  it('is somebody else’s list when it is known but not on this visitor’s', async () => {
    // Tokyo is a default. Take it off the list, and its page sends them home.
    const tokyo = '/place/35.676_139.650'
    assert.equal((await get(tokyo)).status, 200)
    await send('WeatherMachine', { type: 'REMOVE_PLACE', id: '35.676_139.650', viewing: '51.507_-0.128' })
    const res = await get(tokyo)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/')
  })
})

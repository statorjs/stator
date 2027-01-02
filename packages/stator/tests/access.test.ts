import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { defineMachine, events } from '../src/server/define-machine.ts'
import StaffMachine from './fixtures/access/machines/staff.ts'
import { sidCookie } from './helpers/session-cookie.ts'

/**
 * A shared machine's `access` rule decides who reaches it from a browser: to
 * show it on a page, to hold a live connection to it and to send it an
 * event. With no rule no browser reaches it. Server code is not asked.
 */

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, 'fixtures/access')
const REFUSED = { error: 'this session may not reach that machine' }

let app: StatorApp
let staff: string
let visitor: string

async function signIn(role: string): Promise<string> {
  const res = await app.fetch(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' },
      body: new URLSearchParams({ role }),
    }),
  )
  const sid = res.headers
    .getSetCookie()
    .map((c) => /stator_sid=([^;]+)/.exec(c)?.[1])
    .filter(Boolean)
    .at(-1)
  return sidCookie(sid)
}

before(async () => {
  app = await createApp({
    events: { gate: 'off' },
    machinesDir: resolve(root, 'machines'),
    routesDir: resolve(root, 'routes'),
    buildId: 'B1',
  })
  staff = await signIn('staff')
  visitor = await signIn('visitor')
})

const get = (path: string, cookie?: string) =>
  app.fetch(new Request(`http://localhost${path}`, { headers: cookie ? { Cookie: cookie } : {} }))

const send = (path: string, machine: string, type: string, cookie?: string) =>
  app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET ${path}`,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({ machine, event: { type } }),
    }),
  )

const post = (path: string, cookie?: string) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { Origin: 'http://localhost', ...(cookie ? { Cookie: cookie } : {}) },
    }),
  )

/** The first frame of a fresh live connection. */
async function firstFrame(path: string, cookie?: string): Promise<Record<string, unknown>> {
  const abort = new AbortController()
  const res = await app.fetch(
    new Request(
      `http://localhost/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=c1&build=B1`,
      { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal },
    ),
  )
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const deadline = Date.now() + 2000
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const frame = /data: (\{.*\})\n/.exec(buffer)
      if (frame) return JSON.parse(frame[1]!)
    }
  } finally {
    abort.abort()
    reader.cancel().catch(() => {})
  }
  throw new Error(`no frame: ${buffer}`)
}

const shown = (html: string) => /id="n"[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(html)?.[1]
const stateOf = (name: string): { count: number; notes: number; ticks: number } =>
  (
    app.store.sharedInstance(name)!.actor.getSnapshot() as {
      context: { count: number; notes: number; ticks: number }
    }
  ).context

describe('a shared machine with no access rule', () => {
  it('is not shown on a page', async () => {
    assert.equal((await get('/closed')).status, 403)
    assert.equal((await get('/closed', staff)).status, 403)
  })

  it('takes no event from a browser', async () => {
    const res = await send('/closed', 'ClosedMachine', 'TICK', staff)
    assert.equal(res.status, 403)
    assert.deepStrictEqual(await res.json(), REFUSED)
    assert.equal(stateOf('ClosedMachine').ticks, 0)
  })

  it('is still the app’s own to send to', async () => {
    const { default: Closed } = await import('./fixtures/access/machines/closed.ts')
    assert.deepStrictEqual(await app.dispatch(Closed, { type: 'TICK' }), { committed: true })
    assert.equal(stateOf('ClosedMachine').ticks, 1)
  })
})

describe('a shared machine open to anyone', () => {
  it('is shown to a visitor with no session, and the page stays cacheable', async () => {
    const res = await get('/open')
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('set-cookie'), null)
  })

  it('takes a browser’s event and answers with the change', async () => {
    const before = stateOf('OpenMachine').count
    const res = await send('/open', 'OpenMachine', 'BUMP')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { committed: boolean; patches: unknown[] }
    assert.equal(body.committed, true)
    assert.equal(body.patches.length, 1)
    assert.equal(stateOf('OpenMachine').count, before + 1)
    assert.equal(shown(await (await get('/open')).text()), String(before + 1))
  })

  it('still refuses an event only server code may send', async () => {
    const res = await send('/open', 'OpenMachine', 'RESET')
    assert.equal(res.status, 403)
    assert.deepStrictEqual(await res.json(), { error: 'event type "RESET" is server-only' })
  })

  it('opens a live connection', async () => {
    assert.ok('patches' in (await firstFrame('/open')))
  })
})

describe('a shared machine open to some', () => {
  it('is shown to a session its rule lets in', async () => {
    const res = await get('/staff', staff)
    assert.equal(res.status, 200)
    assert.doesNotMatch(res.headers.get('cache-control') ?? '', /public/)
  })

  it('is not shown to anyone else', async () => {
    assert.equal((await get('/staff')).status, 403)
    assert.equal((await get('/staff', visitor)).status, 403)
  })

  it('takes an event from a session its rule lets in, and from nobody else', async () => {
    const before = stateOf('StaffMachine').notes
    for (const cookie of [undefined, visitor]) {
      const refused = await send('/staff', 'StaffMachine', 'ADD', cookie)
      assert.equal(refused.status, 403)
      assert.deepStrictEqual(await refused.json(), REFUSED)
    }
    assert.equal(stateOf('StaffMachine').notes, before)

    const res = await send('/staff', 'StaffMachine', 'ADD', staff)
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as { committed: boolean }).committed, true)
    assert.equal(stateOf('StaffMachine').notes, before + 1)
  })

  it('tells a page that may not reach it to load again when it connects', async () => {
    assert.ok('patches' in (await firstFrame('/staff', staff)))
    const frame = await firstFrame('/staff', visitor)
    assert.equal((frame.directives as { type: string }[])[0]?.type, 'reload')
  })

  it('is read by a data route for the person asking', async () => {
    const ok = await get('/notes.json', staff)
    assert.equal(ok.status, 200)
    assert.equal(typeof ((await ok.json()) as { notes: number }).notes, 'number')
    const refused = await get('/notes.json', visitor)
    assert.equal(refused.status, 403)
    assert.deepStrictEqual(await refused.json(), REFUSED)
  })

  it('is sent to by a route for the person, or as the system', async () => {
    const before = stateOf('StaffMachine').notes
    const refused = await post('/add', visitor)
    assert.equal(refused.status, 403)
    assert.deepStrictEqual(await refused.json(), REFUSED)
    assert.equal(stateOf('StaffMachine').notes, before)

    assert.deepStrictEqual(await (await post('/add', staff)).json(), { committed: true })
    assert.deepStrictEqual(await (await post('/add?as=system', visitor)).json(), {
      committed: true,
    })
    assert.equal(stateOf('StaffMachine').notes, before + 2)
  })
})

describe('a session machine open to some', () => {
  it('is handed to a session its rule lets in, and to nobody else', async () => {
    assert.equal(shown(await (await get('/desk', staff)).text()), '0')
    assert.equal(shown(await (await get('/desk', visitor)).text()), 'not yours')
    assert.equal(shown(await (await get('/desk')).text()), 'not yours')
  })

  it('takes an event from a session its rule lets in, and from nobody else', async () => {
    for (const cookie of [undefined, visitor]) {
      const refused = await send('/desk', 'StaffDesk', 'STAMP', cookie)
      assert.equal(refused.status, 403)
      assert.deepStrictEqual(await refused.json(), REFUSED)
    }
    const res = await send('/desk', 'StaffDesk', 'STAMP', staff)
    assert.equal(((await res.json()) as { committed: boolean }).committed, true)
    assert.equal(shown(await (await get('/desk', staff)).text()), '1')
  })
})

describe('a page that names a machine and does not read it', () => {
  it('is shown to a visitor who may not reach the machine', async () => {
    for (const cookie of [undefined, visitor]) {
      const res = await get('/mixed', cookie)
      assert.equal(res.status, 200)
      assert.match(await res.text(), /id="guest"/)
    }
  })

  it('shows the machine to a session that may reach it', async () => {
    const res = await get('/mixed', staff)
    assert.equal(res.status, 200)
    assert.match(await res.text(), /id="n"/)
  })

  it('holds a live connection for either', async () => {
    // The guest's page binds nothing, so its first frame carries no patches.
    const guest = await firstFrame('/mixed', visitor)
    assert.ok('stream' in guest)
    assert.equal('directives' in guest, false)
    assert.ok('patches' in (await firstFrame('/mixed', staff)))
  })
})

describe('a session whose claims change while its page is open', () => {
  /** A live connection: its frames so far, and whether the server has closed it. */
  async function connect(path: string, cookie: string) {
    const abort = new AbortController()
    const res = await app.fetch(
      new Request(
        `http://localhost/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=c9&build=B1`,
        { headers: { Cookie: cookie }, signal: abort.signal },
      ),
    )
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let ended = false
    let pending: ReturnType<typeof reader.read> | undefined
    const until = async (enough: () => boolean, ms = 1000) => {
      const deadline = Date.now() + ms
      while (!enough() && !ended && Date.now() < deadline) {
        pending ??= reader.read()
        const next = await Promise.race([
          pending,
          new Promise<null>((r) => setTimeout(() => r(null), 50)),
        ])
        if (!next) continue
        pending = undefined
        if (next.done) ended = true
        else buffer += decoder.decode(next.value, { stream: true })
      }
    }
    await until(() => buffer.includes('data: '))
    return {
      until,
      frames: () => buffer,
      ended: () => ended,
      close: () => {
        abort.abort()
        reader.cancel().catch(() => {})
      },
    }
  }

  const demote = (cookie: string, role: string) =>
    app.fetch(
      new Request('http://localhost/demote', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: 'http://localhost',
          Cookie: cookie,
        },
        body: new URLSearchParams({ role }),
      }),
    )

  for (const path of ['/staff', '/asks']) {
    it(`closes the connection to ${path}, sends it nothing more, and tells it to load again when it comes back`, async () => {
      const cookie = await signIn('staff')
      const page = await connect(path, cookie)
      try {
        assert.match(page.frames(), /"patches"/)
        assert.equal((await demote(cookie, 'visitor')).status, 200)
        await page.until(() => false, 200)
        assert.equal(page.ended(), true, 'the server closed the connection')
        const before = page.frames()
        // A change to the machine after that reaches nobody it should not.
        await app.dispatch(StaffMachine, { type: 'ADD' })
        await page.until(() => false, 100)
        assert.equal(page.frames(), before)
      } finally {
        page.close()
      }
      // The browser connects again with the same cookie, and is asked afresh.
      const frame = await firstFrame(path, cookie)
      assert.equal((frame.directives as { type: string }[])[0]?.type, 'reload')
      // Loading again is the route's own answer for who the session now is.
      const again = await get(path, cookie)
      assert.equal(again.status, path === '/asks' ? 303 : 403)
      // And an event from the page it still shows is refused.
      assert.equal((await send(path, 'StaffMachine', 'ADD', cookie)).status, 403)
    })
  }

  it('lets a session in again as soon as its claims say so', async () => {
    const cookie = await signIn('visitor')
    assert.equal((await get('/staff', cookie)).status, 403)
    await demote(cookie, 'staff')
    assert.equal((await get('/staff', cookie)).status, 200)
    assert.ok('patches' in (await firstFrame('/staff', cookie)))
  })
})

describe('declaring access', () => {
  const base = {
    events: events({}),
    context: {},
    initial: 'a',
    states: { a: {} },
  }

  it('narrows a session machine by the claims, and takes no key', () => {
    const admins = defineMachine({
      ...base,
      name: 'Mine',
      lifecycle: 'session',
      access: (claims: { role?: string } | undefined) => claims?.role === 'admin',
    } as never) as { access?: (claims: unknown) => boolean }
    assert.equal(admins.access?.({ role: 'admin' }), true)
    assert.equal(admins.access?.({ role: 'viewer' }), false)
    assert.throws(
      () =>
        defineMachine({
          ...base,
          name: 'Mine',
          lifecycle: 'session',
          access: (_claims: unknown, _key: string) => true,
        } as never),
      /session machine whose access rule takes a key/,
    )
  })

  it('must be a function', () => {
    assert.throws(
      () => defineMachine({ ...base, name: 'Odd', lifecycle: 'shared', access: true } as never),
      /access that is not a function/,
    )
  })

  it('refuses lifecycle: app with what to write', () => {
    assert.throws(
      () => defineMachine({ ...base, name: 'Old', lifecycle: 'app' } as never),
      /lifecycle: 'app', which 4\.0 renamed/,
    )
  })
})

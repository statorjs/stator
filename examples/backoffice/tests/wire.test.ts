import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * The back office over HTTP, as a browser drives it: the door, the list, and
 * a write from the guard's answer through to the row in the database.
 */

process.env.BACKOFFICE_DB = 'memory://'

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp

before(async () => {
  const { createDevApp } = await import('@statorjs/stator/dev')
  app = await createDevApp({
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
    staticDir: resolve(here, '../static'),
  })
}, { timeout: 30_000 })

after(async () => {
  await app.close()
  const { closeDatabase } = await import('../lib/db.ts')
  await closeDatabase()
})

// A response that rotates the session sets the cookie twice, and the last one
// is the session a browser carries on with.
const sidOf = (res: Response) =>
  [...(res.headers.get('set-cookie') ?? '').matchAll(/stator_sid=([^;,\s]+)/g)].at(-1)?.[1]

/** A signed-in session's cookie. */
async function signIn(email: string): Promise<string> {
  const res = await app.fetch(
    new Request('http://test/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
      body: new URLSearchParams({ email, password: 'backoffice' }),
    }),
  )
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/')
  const sid = sidOf(res)
  assert.ok(sid, 'signing in sets the session cookie')
  return `stator_sid=${sid}`
}

const page = (cookie: string, path: string) =>
  app.fetch(new Request(`http://test${path}`, { headers: { Cookie: cookie, Accept: 'text/html' } }))

type Answer = {
  status: number
  committed?: boolean
  refusal?: { code: string; message?: string; issues?: { path: string[]; message: string }[] }
  directives?: { type: string; to?: string }[]
}

/** Post a form the way the page runtime does, and read its answer. */
async function post(cookie: string, path: string, fields: Record<string, string>): Promise<Answer> {
  const res = await app.fetch(
    new Request(`http://test${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', Cookie: cookie },
      body: new URLSearchParams(fields),
    }),
  )
  return { status: res.status, ...((await res.json()) as object) }
}

/** Send an event the way a page does, and read its answer. */
async function send(
  cookie: string,
  machine: string,
  event: Record<string, unknown>,
  path = '/',
): Promise<Answer & { error?: string; patches?: { op: string; value?: string }[] }> {
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stator-Route': `GET ${path}`, Cookie: cookie },
      body: JSON.stringify({ machine, event }),
    }),
  )
  return { status: res.status, ...((await res.json()) as object) }
}

/** The list page. Its organisation's customers are loaded before it renders,
 *  for the first person to open it as for everyone after. */
async function listPage(cookie: string, path = '/'): Promise<string> {
  const html = await (await page(cookie, path)).text()
  assert.doesNotMatch(html, /Reading the customers again/)
  return html
}

const NORTHWIND = 'OrgCustomers["northwind"]'

// What the customer form posts: every value is text, and a ticked box is `on`.
const fields = { name: 'Wire Test', email: 'wire@test.example', plan: 'team', seats: '3', active: 'on' }

describe('the door', () => {
  it('sends anyone who is not signed in to the sign-in page', async () => {
    const res = await app.fetch(new Request('http://test/', { headers: { Accept: 'text/html' } }))
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/login')
  })

  it('does not sign in a wrong password', async () => {
    const res = await app.fetch(
      new Request('http://test/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ email: 'admin@example.test', password: 'wrong' }),
      }),
    )
    assert.equal(res.status, 422)
    const answer = (await res.json()) as { committed: boolean; refusal: { code: string; message: string } }
    assert.equal(answer.committed, false)
    assert.equal(answer.refusal.code, 'bad-credentials')
    const cookie = `stator_sid=${sidOf(res)}`
    assert.equal((await page(cookie, '/')).status, 302)
  })

  it('refuses a browser that claims to have signed in as someone else', async () => {
    const cookie = await signIn('viewer@example.test')
    const res = await app.fetch(
      new Request('http://test/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /', Cookie: cookie },
        body: JSON.stringify({
          machine: 'StaffMachine',
          event: { type: 'SIGNED_IN', staffId: 1, name: 'Mallory', role: 'admin' },
        }),
      }),
    )
    assert.equal(res.status, 403)
    assert.doesNotMatch(await (await page(cookie, '/')).text(), /New customer/)
  })

  it('signs out, and the old session is no longer let in', async () => {
    const cookie = await signIn('admin@example.test')
    const res = await app.fetch(
      new Request('http://test/auth/logout', {
        method: 'POST',
        headers: { Cookie: cookie, Accept: 'text/html' },
      }),
    )
    assert.equal(res.headers.get('location'), '/login')
    assert.equal((await page(cookie, '/')).status, 302)
    assert.equal((await page(`stator_sid=${sidOf(res)}`, '/')).status, 302)
  })
})

describe('the customer list', () => {
  it('searches, sorts and pages from the URL', async () => {
    const cookie = await signIn('viewer@example.test')
    const html = await listPage(cookie, '/?q=hopper&sort=seats&dir=desc')
    assert.match(html, /\d+ customers · page 1 of \d+/)
    assert.match(html, /aria-sort="descending"/)
    const names = [...html.matchAll(/href="\/customers\/\d+"[^>]*>(?:<span[^>]*>)?([^<]+)</g)].map(
      (m) => m[1],
    )
    assert.ok(names.length > 0 && names.every((n) => /hopper/i.test(n!)))
    assert.doesNotMatch(html, /New customer/, 'a viewer is not offered the new-customer page')

    const second = await listPage(cookie, '/?page=2')
    assert.match(second, /240 customers · page 2 of 12/)
    assert.match(second, /rel="prev"/)
  })

  it('is full for the first person to open it', async () => {
    // Nobody from Umbra has opened the list in this process, so this request
    // is the one that starts Umbra's instance.
    const html = await (await page(await signIn('admin@umbra.test'), '/')).text()
    assert.match(html, /36 customers · page 1 of 2/)
    assert.equal([...html.matchAll(/href="\/customers\/\d+"/g)].length, 20)
  })

  it('is the organisation the session signed in to, and no other', async () => {
    const umbra = await listPage(await signIn('admin@umbra.test'))
    assert.match(umbra, /36 customers · page 1 of 2/)
    assert.match(umbra, /\.umbra\.example/)
    const northwind = await listPage(await signIn('admin@example.test'))
    assert.doesNotMatch(northwind, /\.umbra\.example/)
  })
})

describe('an edit page', () => {
  it('starts the form from the row, and says so when the id has no customer', async () => {
    const cookie = await signIn('admin@example.test')
    const found = await (await page(cookie, '/customers/3')).text()
    assert.match(found, /<form[^>]* action="\/customers\/update"/)
    assert.match(found, /name="id"[^>]*value="3"/)
    assert.match(found, /name="email"[^>]*value="alan\.knuth\.3@fable\.example"/)

    const missing = await page(cookie, '/customers/99999')
    assert.equal(missing.status, 404)
    assert.match(await missing.text(), /No customer has that id\./)
  })
})

describe('an action on a row', () => {
  const seatsOf = async (cookie: string, id: number) =>
    Number(/name="seats"[^>]*value="(\d+)"/.exec(await (await page(cookie, `/customers/${id}`)).text())?.[1])
  const pausedOf = async (cookie: string, id: number) =>
    !/name="active"[^>]*checked/.test(await (await page(cookie, `/customers/${id}`)).text())
  /** The database is written just after the list, by the event's effect. */
  const settled = () => new Promise((r) => setTimeout(r, 40))

  it('is offered to an admin and not to a viewer', async () => {
    const admin = await listPage(await signIn('admin@example.test'))
    assert.match(admin, /aria-label="Add a seat"/)
    assert.match(admin, />Pause</)

    const viewer = await signIn('viewer@example.test')
    assert.doesNotMatch(await listPage(viewer), /aria-label="Add a seat"|>Pause</)
    const before = await seatsOf(viewer, 1)
    // The buttons are not drawn for a viewer, and one who sends the event
    // anyway is refused by the list's own guard, with the reason.
    const answer = await send(viewer, NORTHWIND, { type: 'SEATS', id: 1, by: 1 })
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'forbidden')
    assert.match(answer.refusal?.message ?? '', /can view customers but not change them/)
    await settled()
    assert.equal(await seatsOf(viewer, 1), before)
  })

  it('is an event to the organisation’s list, answered with the cell that changed', async () => {
    const cookie = await signIn('admin@example.test')
    await listPage(cookie)
    const before = await seatsOf(cookie, 1)

    const added = await send(cookie, NORTHWIND, { type: 'SEATS', id: 1, by: 1 })
    assert.equal(added.status, 200)
    assert.equal(added.committed, true)
    assert.ok(added.patches?.some((p) => p.value === String(before + 1)), JSON.stringify(added))
    await settled()
    assert.equal(await seatsOf(cookie, 1), before + 1, 'the effect wrote the row')

    assert.equal((await send(cookie, NORTHWIND, { type: 'SEATS', id: 1, by: -1 })).committed, true)
    await settled()
    assert.equal(await seatsOf(cookie, 1), before)

    const was = await pausedOf(cookie, 1)
    assert.equal((await send(cookie, NORTHWIND, { type: 'ACTIVE', id: 1 })).committed, true)
    await settled()
    assert.equal(await pausedOf(cookie, 1), !was)
    await send(cookie, NORTHWIND, { type: 'ACTIVE', id: 1 })
  })

  it('refuses a step it does not offer, and a customer that is not in the list', async () => {
    const cookie = await signIn('admin@example.test')
    await listPage(cookie)
    assert.equal((await send(cookie, NORTHWIND, { type: 'SEATS', id: 1, by: 50 })).status, 422)
    const gone = await send(cookie, NORTHWIND, { type: 'ACTIVE', id: 99999 })
    assert.equal(gone.committed, false)
  })

  it('patches another person’s open list, and moves the row where the order asks', async () => {
    const admin = await signIn('admin@example.test')
    await listPage(admin)
    const viewer = await signIn('viewer@example.test')
    // The viewer has the list open, ordered by seats, fewest first: every
    // customer on its first page holds one seat.
    const path = '/?sort=seats'
    const first = /href="\/customers\/(\d+)"/.exec(await listPage(viewer, path))
    const id = Number(first?.[1])
    assert.ok(id > 0)

    const abort = new AbortController()
    const res = await app.fetch(
      new Request(`http://test/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=viewer-tab`, {
        headers: { Cookie: viewer },
        signal: abort.signal,
      }),
    )
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const framesSoFar = () => [...buffer.matchAll(/data: (\{.*\})\n/g)].map((m) => JSON.parse(m[1]!))
    const readUntil = async (enough: () => boolean) => {
      const deadline = Date.now() + 2000
      while (!enough() && Date.now() < deadline) {
        const next = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), 100)),
        ])
        if (next && !next.done) buffer += decoder.decode(next.value, { stream: true })
      }
    }
    try {
      await readUntil(() => framesSoFar().length >= 1)
      const connected = framesSoFar().length
      // The admin gives that customer a second seat, so it no longer belongs
      // at the top of a list ordered by seats.
      assert.equal((await send(admin, NORTHWIND, { type: 'SEATS', id, by: 1 })).committed, true)
      await readUntil(() => framesSoFar().length > connected)
      const ops = framesSoFar()
        .slice(connected)
        .flatMap((f) => (f.patches ?? []) as { op: string }[])
        .map((p) => p.op)
      assert.ok(ops.length > 0, 'the viewer’s page was sent the change')
      assert.ok(
        ops.some((op) => op !== 'text'),
        `the row left the first page or moved within it: ${ops.join(', ')}`,
      )
    } finally {
      abort.abort()
      reader.cancel().catch(() => {})
      await send(admin, NORTHWIND, { type: 'SEATS', id, by: -1 })
    }
  })

  it('cannot be sent to another organisation’s list', async () => {
    const umbra = await signIn('admin@umbra.test')
    await listPage(umbra)
    const northwind = await signIn('admin@example.test')
    const before = await seatsOf(northwind, 1)
    // Umbra's page, asked to change a Northwind customer.
    const answer = await send(umbra, NORTHWIND, { type: 'SEATS', id: 1, by: 1 })
    assert.equal(answer.status, 403)
    await settled()
    assert.equal(await seatsOf(northwind, 1), before)
    // And the edit page for that customer is not found from Umbra.
    assert.equal((await page(umbra, '/customers/1')).status, 404)
  })
})

describe('a write', () => {
  it('is refused for a viewer, with the reason', async () => {
    const cookie = await signIn('viewer@example.test')
    const answer = await post(cookie, '/customers/create', fields)
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'forbidden')
    assert.match(await listPage(cookie, '/?q=wire@test'), /No customers match that search\./)
  })

  it('creates, edits and deletes a customer, and the list says so each time', async () => {
    const cookie = await signIn('admin@example.test')

    const created = await post(cookie, '/customers/create', fields)
    assert.equal(created.status, 200)
    assert.deepStrictEqual(created.directives, [{ type: 'navigate', to: '/' }])
    const listed = await listPage(cookie, '/?q=wire@test')
    assert.match(listed, /Wire Test was created\./)
    assert.match(listed, /wire@test\.example/, 'the list was told of the new row')

    // A box left clear is not sent at all, and that reads as inactive.
    const { active: _active, ...unticked } = fields
    const edited = await post(cookie, '/customers/update', { ...unticked, id: '277', name: 'Wire Edited', seats: '9' })
    assert.equal(edited.status, 200)
    const row = await (await page(cookie, '/customers/277')).text()
    assert.match(row, /name="name"[^>]*value="Wire Edited"/)
    assert.match(row, /name="seats"[^>]*value="9"/)
    assert.doesNotMatch(row, /name="active"[^>]*checked/)

    assert.equal((await post(cookie, '/customers/delete', { id: '277' })).status, 200)
    const list = await listPage(cookie, '/?q=wire@test')
    assert.match(list, /Wire Edited was deleted\./)
    assert.match(list, /No customers match that search\./)
  })

  it('answers an email the database already holds under the email field', async () => {
    const cookie = await signIn('admin@example.test')
    const taken = await post(cookie, '/customers/create', { ...fields, email: 'alan.knuth.3@fable.example' })
    assert.equal(taken.status, 422)
    assert.equal(taken.refusal?.code, 'email-taken')
    assert.deepStrictEqual(taken.refusal?.issues, [
      { path: ['email'], message: 'Another customer already has that email.' },
    ])
  })

  it('answers an edit to a customer that has been deleted', async () => {
    const cookie = await signIn('admin@example.test')
    const gone = await post(cookie, '/customers/update', { ...fields, id: '99999' })
    assert.equal(gone.status, 422)
    assert.equal(gone.refusal?.code, 'gone')
  })

  it('refuses a form that is the wrong shape, field by field, before anything runs', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await post(cookie, '/customers/create', { ...fields, seats: '', email: 'nope' })
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'invalid')
    assert.deepStrictEqual(answer.refusal?.issues?.map((issue) => issue.path[0]).sort(), ['email', 'seats'])
  })

  it('redirects a form posted with no script to the list', async () => {
    const cookie = await signIn('admin@example.test')
    const res = await app.fetch(
      new Request('http://test/customers/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html', Cookie: cookie },
        body: new URLSearchParams({ ...fields, email: 'noscript@test.example' }),
      }),
    )
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/')
  })

  it('refuses a browser that says a write happened', async () => {
    const cookie = await signIn('admin@example.test')
    const res = await app.fetch(
      new Request('http://test/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /', Cookie: cookie },
        body: JSON.stringify({ machine: 'EditorMachine', event: { type: 'WROTE', did: 'created', id: 1, name: 'x' } }),
      }),
    )
    assert.equal(res.status, 403)
  })
})

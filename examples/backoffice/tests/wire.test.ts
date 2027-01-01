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

/** Send an event the way a page does, and read its answer. */
async function send(
  cookie: string,
  machine: string,
  event: Record<string, unknown>,
  path = '/',
  /** The page load that sends it, as the page runtime names itself. */
  client?: string,
): Promise<Answer & { error?: string; patches?: { op: string; value?: string }[] }> {
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET ${path}`,
        Cookie: cookie,
        ...(client ? { 'X-Stator-Client': client } : {}),
      },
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

describe('a form', () => {
  const editPage = async (cookie: string, id: number) => (await page(cookie, `/customers/${id}`)).text()
  /** The database answers a form just after the machine has taken it. */
  const settled = () => new Promise((r) => setTimeout(r, 60))
  // What the form's controls send: a number and a yes or no, not text.
  const fields = { name: 'Wire Test', email: 'wire@test.example', plan: 'team', seats: 3, active: true }
  const submit = (cookie: string, event: Record<string, unknown>, path: string, client?: string) =>
    send(cookie, NORTHWIND, event, path, client)
  /** The id of the one customer a search finds. */
  const idOf = async (cookie: string, q: string) =>
    Number(/href="\/customers\/(\d+)"/.exec(await listPage(cookie, `/?q=${encodeURIComponent(q)}`))?.[1])

  it('is refused for a viewer, with the reason, and is not offered a save', async () => {
    const viewer = await signIn('viewer@example.test')
    const answer = await submit(viewer, { type: 'CREATE', ...fields }, '/customers/new')
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'forbidden')
    assert.equal(answer.refusal?.message, 'Your account can view customers but not change them.')
    const shown = await editPage(viewer, 3)
    assert.match(shown, /<fieldset[^>]* disabled/)
    assert.doesNotMatch(shown, />Save</)
  })

  it('is refused field by field when it is the wrong shape, before anything runs', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await submit(cookie, { type: 'CREATE', ...fields, seats: 0, email: 'nope' }, '/customers/new')
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'invalid')
    assert.deepStrictEqual(answer.refusal?.issues?.map((issue) => issue.path[0]).sort(), ['email', 'seats'])
  })

  it('is answered with a working state, and the page is patched when the database has answered', async () => {
    const cookie = await signIn('admin@example.test')
    assert.doesNotMatch(await editPage(cookie, 7), /Saving…/)
    const answer = await submit(cookie, { type: 'SAVE', id: 7, ...fields, name: 'Machine Saved', email: 'machine.saved@test.example' }, '/customers/7')
    assert.equal(answer.committed, true)
    assert.match(JSON.stringify(answer.patches), /Saving…/)
    await settled()
    const after = await editPage(cookie, 7)
    assert.doesNotMatch(after, /Saving…/)
    assert.match(after, /name="name"[^>]*value="Machine Saved"/)
  })

  it('creates, edits and deletes a customer, and the list says so each time until it is dismissed', async () => {
    const cookie = await signIn('admin@example.test')

    assert.equal((await submit(cookie, { type: 'CREATE', ...fields }, '/customers/new')).committed, true)
    await settled()
    const listed = await listPage(cookie, '/?q=wire@test')
    assert.match(listed, /Wire Test was created\./)
    assert.match(listed, /wire@test\.example/, 'the new row is in the list')
    const id = await idOf(cookie, 'wire@test')
    assert.ok(id > 0)

    const edit = { type: 'SAVE', id, ...fields, name: 'Wire Edited', seats: 9, active: false }
    assert.equal((await submit(cookie, edit, `/customers/${id}`)).committed, true)
    await settled()
    const row = await editPage(cookie, id)
    assert.match(row, /name="name"[^>]*value="Wire Edited"/)
    assert.match(row, /name="seats"[^>]*value="9"/)
    assert.doesNotMatch(row, /name="active"[^>]*checked/)
    assert.match(await listPage(cookie), /Wire Edited was updated\./)

    assert.equal((await submit(cookie, { type: 'DELETE', id }, `/customers/${id}`)).committed, true)
    await settled()
    const list = await listPage(cookie, '/?q=wire@test')
    assert.match(list, /Wire Edited was deleted\./)
    assert.match(list, /No customers match that search\./)
    assert.equal((await page(cookie, `/customers/${id}`)).status, 404)

    // The note is this person's, and theirs to dismiss.
    const viewer = await signIn('viewer@example.test')
    assert.doesNotMatch(await listPage(viewer), /was deleted\./)
    assert.equal((await send(cookie, NORTHWIND, { type: 'DISMISS' })).committed, true)
    assert.doesNotMatch(await listPage(cookie), /was deleted\./)
  })

  it('takes an email another customer has, and says so under the field once the database has refused it', async () => {
    const cookie = await signIn('admin@example.test')
    const taken = /name="email"[^>]*value="([^"]+)"/.exec(await editPage(cookie, 9))?.[1]
    const answer = await submit(cookie, { type: 'SAVE', id: 8, ...fields, email: taken }, '/customers/8')
    assert.equal(answer.committed, true)
    await settled()
    const after = await editPage(cookie, 8)
    assert.match(after, /Another customer already has that email\./)
    assert.doesNotMatch(after, /name="name"[^>]*value="Wire Test"/)
    // The new-customer form is another form, and shows nothing of this.
    assert.doesNotMatch(await (await page(cookie, '/customers/new')).text(), /already has that email/)
  })

  it('says so when the customer was deleted while the form was open', async () => {
    const cookie = await signIn('admin@example.test')
    // The row leaves the table behind the machine's back, as a deploy's
    // script or another service would take it.
    const { sql } = await import('../lib/db.ts')
    await sql`delete from customers where id = 12 and org = 'northwind'`
    const answer = await submit(cookie, { type: 'SAVE', id: 12, ...fields, email: 'gone@test.example' }, '/customers/12')
    assert.equal(answer.committed, true)
    await settled()
    assert.match(await editPage(cookie, 12), /That customer no longer exists\./)
  })

  it('cannot be told by a browser what the database said', async () => {
    const cookie = await signIn('admin@example.test')
    const res = await app.fetch(
      new Request('http://test/__events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /', Cookie: cookie },
        body: JSON.stringify({ machine: NORTHWIND, event: { type: 'WROTE', by: 1, did: 'created', id: 1, name: 'x' } }),
      }),
    )
    assert.equal(res.status, 403)
  })

  it('sends the page that saved back to the list, over its live connection, and no other page', async () => {
    const cookie = await signIn('admin@example.test')
    const path = '/customers/11'
    await editPage(cookie, 11)
    const connect = async (route: string, client: string) => {
      const abort = new AbortController()
      const res = await app.fetch(
        new Request(`http://test/__sse?route=${encodeURIComponent(`GET ${route}`)}&client=${client}`, {
          headers: { Cookie: cookie },
          signal: abort.signal,
        }),
      )
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let pending: ReturnType<typeof reader.read> | undefined
      const until = async (enough: () => boolean, ms = 2000) => {
        const deadline = Date.now() + ms
        while (!enough() && Date.now() < deadline) {
          pending ??= reader.read()
          const next = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), 50))])
          if (!next) continue
          pending = undefined
          if (next.done) break
          buffer += decoder.decode(next.value, { stream: true })
        }
        return buffer
      }
      await until(() => buffer.includes('data: '))
      return {
        until,
        close: () => {
          abort.abort()
          reader.cancel().catch(() => {})
        },
      }
    }
    const form = await connect(path, 'edit-tab')
    const list = await connect('/', 'list-tab')
    try {
      const event = { type: 'SAVE', id: 11, ...fields, name: 'Live Saved', email: 'live.saved@test.example' }
      assert.equal((await submit(cookie, event, path, 'edit-tab')).committed, true)
      assert.match(await form.until(() => false, 300), /"type":"navigate","to":"\/"/)
      assert.doesNotMatch(await list.until(() => false, 200), /navigate/)
    } finally {
      form.close()
      list.close()
    }
  })
})

describe('the log', () => {
  const settled = () => new Promise((r) => setTimeout(r, 60))
  const fields = { plan: 'team', seats: 3, active: true }
  const create = (cookie: string, name: string, email: string) =>
    send(cookie, 'OrgCustomers["northwind"]', { type: 'CREATE', ...fields, name, email }, '/customers/new')
  /** The log as a reader sees it, without its markup. */
  const log = async (cookie: string) => {
    const html = await (await page(cookie, '/log')).text()
    return html.slice(html.indexOf('<h1')).replace(/<[^>]+>/g, '')
  }

  it('is the audit table, shown as each row is written, for the organisation the write was in', async () => {
    const ada = await signIn('admin@example.test')
    const uma = await signIn('admin@umbra.test')
    assert.match(await log(ada), /Ada Admin signed in/)
    assert.match(await log(uma), /Uma Admin signed in/)
    assert.doesNotMatch(await log(uma), /Ada Admin/, "another organisation's sign-in is not here")

    assert.equal((await create(ada, 'Logged Customer', 'logged@test.example')).committed, true)
    await settled()

    // The database answered the write some time after the request ended, and
    // the log still knows whose it was and how the row stands.
    assert.match(await log(ada), /Ada Admin created Logged Customer \(3 seats\)/)
    assert.doesNotMatch(await log(uma), /Logged Customer/)
  })

  it('is not written for a write that was refused', async () => {
    const viewer = await signIn('viewer@example.test')
    assert.equal((await create(viewer, 'Never Logged', 'never@test.example')).committed, false)
    await settled()
    assert.doesNotMatch(await log(viewer), /Never Logged/)
  })
})

describe('suspending a staff member', () => {
  const settled = () => new Promise((r) => setTimeout(r, 80))
  const STAFF = 'OrgStaff["northwind"]'
  const idOf = async (email: string) => {
    const { sql } = await import('../lib/db.ts')
    return (await sql<{ id: number }>`select id from staff where email = ${email}`)[0]!.id
  }
  const suspend = (cookie: string, id: number) => send(cookie, STAFF, { type: 'SUSPEND', id }, '/staff')

  it('is refused by the guard for a viewer, and for an admin who names themself', async () => {
    const vic = await signIn('viewer@example.test')
    const ada = await signIn('admin@example.test')
    const refused = await suspend(vic, await idOf('mia@example.test'))
    assert.equal(refused.committed, false)
    assert.equal(refused.refusal?.code, 'forbidden')
    assert.equal((await suspend(ada, await idOf('admin@example.test'))).refusal?.code, 'forbidden')
  })

  it('is refused when it names someone outside the organisation', async () => {
    const ada = await signIn('admin@example.test')
    const answer = await suspend(ada, await idOf('admin@umbra.test'))
    assert.equal(answer.committed, false)
    assert.equal(answer.refusal?.code, 'not-a-member')
  })

  it('cannot be told by a browser what the database said', async () => {
    const ada = await signIn('admin@example.test')
    const forged = await send(
      ada,
      STAFF,
      { type: 'SUSPENDED', by: 1, id: await idOf('mia@example.test'), entry: { id: 1, at: 0, who: 'x', what: 'y' } },
      '/staff',
    )
    assert.equal(forged.status, 403)
  })

  it('ends the person’s sessions once the database has answered, and is in the log', async () => {
    const ada = await signIn('admin@example.test')
    const vic = await signIn('viewer@example.test')
    const mia = await signIn('mia@example.test')
    const miaAgain = await signIn('mia@example.test')
    assert.equal((await page(mia, '/')).status, 200)

    const answer = await suspend(ada, await idOf('mia@example.test'))
    assert.equal(answer.committed, true)
    await settled()

    // Both of her sessions are ended. The admin's and another viewer's are not.
    for (const cookie of [mia, miaAgain]) {
      const res = await page(cookie, '/')
      assert.equal(res.status, 302)
      assert.match(res.headers.get('location') ?? '', /^\/login/)
    }
    assert.equal((await page(ada, '/')).status, 200)
    assert.equal((await page(vic, '/')).status, 200)

    // She cannot sign in again, and the log says who did it.
    const again = await app.fetch(
      new Request('http://test/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ email: 'mia@example.test', password: 'backoffice' }),
      }),
    )
    assert.equal(again.status, 422)
    const log = (await (await page(ada, '/log')).text()).replace(/<[^>]+>/g, '')
    assert.match(log, /Ada Admin suspended Mia Viewer/)
    const staff = (await (await page(ada, '/staff')).text()).replace(/<[^>]+>/g, ' ')
    assert.match(staff, /Mia Viewer\s+suspended/)
  })

  it('is refused by the write when the admin’s claims are stale, and ends nobody’s session', async () => {
    const { sql } = await import('../lib/db.ts')
    const ada = await signIn('admin@example.test')
    const vic = await signIn('viewer@example.test')
    const adaId = await idOf('admin@example.test')
    // Demoted behind the session: the guard still reads `admin` from the claims.
    await sql`update staff set role = 'viewer' where id = ${adaId}`
    try {
      const answer = await suspend(ada, await idOf('viewer@example.test'))
      assert.equal(answer.committed, true, 'the guard let it through')
      await settled()
      assert.equal((await page(vic, '/')).status, 200)
      const staff = (await (await page(ada, '/staff')).text()).replace(/<[^>]+>/g, ' ')
      assert.match(staff, /The database refused/)
    } finally {
      await sql`update staff set role = 'admin' where id = ${adaId}`
    }
  })
})

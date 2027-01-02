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
  started?: boolean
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

const EDITOR = 'CustomerEditor'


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
  const rowOf = async (id: number) => (await import('../lib/customers.ts')).getCustomer('northwind', id)
  /** The database is written just after the event, by the editor's effect. */
  const settled = () => new Promise((r) => setTimeout(r, 60))

  it('is offered to an admin and not to a viewer, whose session has no editor', async () => {
    const admin = await listPage(await signIn('admin@example.test'))
    assert.match(admin, /aria-label="Add a seat"/)
    assert.match(admin, />Pause</)

    const viewer = await signIn('viewer@example.test')
    assert.doesNotMatch(await listPage(viewer), /aria-label="Add a seat"|>Pause</)
    const before = (await rowOf(1))!.seats
    // A viewer's session is never handed an editor, so one who sends to it
    // anyway is refused before any guard is asked.
    const answer = await send(viewer, EDITOR, { type: 'SEATS', id: 1, by: 1 })
    assert.equal(answer.status, 403)
    await settled()
    assert.equal((await rowOf(1))!.seats, before)
  })

  it('is asked of the database at once, and the list shows what it wrote', async () => {
    const cookie = await signIn('admin@example.test')
    await listPage(cookie)
    const before = (await rowOf(1))!.seats

    const added = await send(cookie, EDITOR, { type: 'SEATS', id: 1, by: 1 })
    assert.equal(added.status, 200)
    assert.equal(added.committed, true)
    // The write is still under way when the answer is given.
    assert.equal(added.started, true)
    await settled()
    assert.equal((await rowOf(1))!.seats, before + 1, 'the effect wrote the row')
    assert.match(await (await page(cookie, '/customers/1')).text(), new RegExp(`name="seats"[^>]*value="${before + 1}"`))

    assert.equal((await send(cookie, EDITOR, { type: 'SEATS', id: 1, by: -1 })).committed, true)
    await settled()
    assert.equal((await rowOf(1))!.seats, before)

    const was = (await rowOf(1))!.active
    assert.equal((await send(cookie, EDITOR, { type: 'ACTIVE', id: 1 })).committed, true)
    await settled()
    assert.equal((await rowOf(1))!.active, !was)
    await send(cookie, EDITOR, { type: 'ACTIVE', id: 1 })
    await settled()
  })

  it('refuses a step it does not offer', async () => {
    const cookie = await signIn('admin@example.test')
    await listPage(cookie)
    assert.equal((await send(cookie, EDITOR, { type: 'SEATS', id: 1, by: 50 })).status, 422)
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
      assert.equal((await send(admin, EDITOR, { type: 'SEATS', id, by: 1 })).committed, true)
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
      await send(admin, EDITOR, { type: 'SEATS', id, by: -1 })
      await settled()
    }
  })

  it('cannot change another organisation’s customer', async () => {
    const umbra = await signIn('admin@umbra.test')
    await listPage(umbra)
    const before = (await rowOf(1))!.seats
    // An Umbra admin's editor, asked to change a Northwind customer. The
    // write names the admin's own organisation, so it finds no row.
    assert.equal((await send(umbra, EDITOR, { type: 'SEATS', id: 1, by: 1 })).committed, true)
    await settled()
    assert.equal((await rowOf(1))!.seats, before)
    // And the edit page for that customer is not found from Umbra.
    assert.equal((await page(umbra, '/customers/1')).status, 404)
  })
})

describe('a form', () => {
  const editPage = async (cookie: string, id: number) => (await page(cookie, `/customers/${id}`)).text()
  const rowOf = async (id: number) => (await import('../lib/customers.ts')).getCustomer('northwind', id)
  /** The database answers a form just after the editor has taken it. */
  const settled = () => new Promise((r) => setTimeout(r, 60))
  // What the form's controls send: a number and a yes or no, not text.
  const fields = { name: 'Wire Test', email: 'wire@test.example', plan: 'team', seats: 3, active: true }
  const submit = (cookie: string, event: Record<string, unknown>, path: string, client?: string) =>
    send(cookie, EDITOR, event, path, client)
  /** An edit of a customer, made from the row as it stands now. */
  const edit = async (id: number, change: Record<string, unknown> = {}) => ({
    type: 'SAVE',
    id,
    version: (await rowOf(id))!.version,
    ...fields,
    ...change,
  })
  /** The id of the one customer a search finds. */
  const idOf = async (cookie: string, q: string) =>
    Number(/href="\/customers\/(\d+)"/.exec(await listPage(cookie, `/?q=${encodeURIComponent(q)}`))?.[1])

  it('is not offered to a viewer, whose session has no editor to send it to', async () => {
    const viewer = await signIn('viewer@example.test')
    const answer = await submit(viewer, { type: 'CREATE', ...fields }, '/customers/new')
    assert.equal(answer.status, 403)
    const shown = await editPage(viewer, 3)
    assert.match(shown, /can view customers but not change them/)
    assert.doesNotMatch(shown, />Save</)
  })

  it('is refused field by field when it is the wrong shape, before anything runs', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await submit(cookie, { type: 'CREATE', ...fields, seats: 0, email: 'nope' }, '/customers/new')
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'invalid')
    assert.deepStrictEqual(answer.refusal?.issues?.map((issue) => issue.path[0]).sort(), ['email', 'seats'])
  })

  it('is taken at once, and the editor asks the database while the page waits', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await submit(cookie, await edit(7, { name: 'Machine Saved', email: 'machine.saved@test.example' }), '/customers/7')
    assert.equal(answer.committed, true)
    // What was typed stays in the form until the database has answered.
    assert.equal(answer.started, true)
    assert.match(JSON.stringify(answer.patches), /Saving…/)
    await settled()
    const after = await editPage(cookie, 7)
    assert.doesNotMatch(after, /Saving…/)
    assert.match(after, /name="name"[^>]*value="Machine Saved"/)
  })

  it('holds this admin’s second form while the first is with the database, and nobody else’s', async () => {
    const here = await signIn('admin@example.test')
    const there = await signIn('admin@example.test')
    // Sent together: the first puts this session's editor in `saving`.
    const [first, second, elsewhere] = await Promise.all([
      submit(here, await edit(13, { email: 'held.one@test.example' }), '/customers/13'),
      submit(here, await edit(14, { email: 'held.two@test.example' }), '/customers/14'),
      submit(there, await edit(15, { email: 'held.three@test.example' }), '/customers/15'),
    ])
    assert.equal(first.committed, true)
    assert.equal(second.committed, false, 'this admin is still saving')
    assert.equal(elsewhere.committed, true, 'another session’s editor is its own')
    await settled()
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

    assert.equal((await submit(cookie, await edit(id, { name: 'Wire Edited', seats: 9, active: false }), `/customers/${id}`)).committed, true)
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
    assert.doesNotMatch(await listPage(await signIn('viewer@example.test')), /was deleted\./)
    assert.equal((await send(cookie, EDITOR, { type: 'DISMISS' })).committed, true)
    assert.doesNotMatch(await listPage(cookie), /was deleted\./)
  })

  it('says under the form when the database refused an email another customer has, to this admin only', async () => {
    const cookie = await signIn('admin@example.test')
    const taken = (await rowOf(9))!.email
    assert.equal((await submit(cookie, await edit(8, { email: taken }), '/customers/8')).committed, true)
    await settled()
    assert.match(await editPage(cookie, 8), /Another customer already has that email\./)
    // The refusal is this admin's editor's, and no other session's.
    const viewer = await signIn('viewer@example.test')
    assert.doesNotMatch(await editPage(viewer, 8), /already has that email/)
    // The new-customer form is another form, and shows nothing of this.
    assert.doesNotMatch(await (await page(cookie, '/customers/new')).text(), /already has that email/)
  })

  it('refuses an edit made from a version someone has saved over since', async () => {
    const cookie = await signIn('admin@example.test')
    const opened = await edit(10)
    assert.equal((await submit(cookie, await edit(10, { name: 'First Save', email: 'first.save@test.example' }), '/customers/10')).committed, true)
    await settled()
    assert.equal((await submit(cookie, { ...opened, name: 'Second Save', email: 'second.save@test.example' }, '/customers/10')).committed, true)
    await settled()
    assert.equal((await rowOf(10))!.name, 'First Save', 'the second save did not overwrite the first')
    assert.match(await editPage(cookie, 10), /Someone else changed this customer since you opened it\./)
  })

  it('says so when the customer was deleted while the form was open', async () => {
    const cookie = await signIn('admin@example.test')
    const opened = await edit(12, { email: 'gone@test.example' })
    // The row leaves the table behind the machine's back, as a deploy's
    // script or another service would take it.
    const { sql } = await import('../lib/db.ts')
    await sql`delete from customers where id = 12 and org = 'northwind'`
    assert.equal((await submit(cookie, opened, '/customers/12')).committed, true)
    await settled()
    // The list still holds the row, so the edit page opens and says why.
    assert.match(await editPage(cookie, 12), /That customer no longer exists\./)
  })

  it('cannot be told by a browser what the database said', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await send(cookie, EDITOR, { type: 'WROTE', did: 'created', id: 1, name: 'x' })
    assert.equal(answer.status, 403)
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
      const event = await edit(11, { name: 'Live Saved', email: 'live.saved@test.example' })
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
    send(cookie, EDITOR, { type: 'CREATE', ...fields, name, email }, '/customers/new')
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
    assert.equal((await create(viewer, 'Never Logged', 'never@test.example')).status, 403)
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

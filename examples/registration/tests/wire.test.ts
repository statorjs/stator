import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'


/**
 * The whole desk arc over the wire, one linear story: register → duplicate
 * refused → resize → fill to capacity → sold out → remove frees seats.
 * A refusal is a `committed: false` dispatch — the form keeps your typing.
 * When the desk's guard says why, the answer is a 422 carrying `refusal`
 * (`invalid` with per-field issues, `duplicate`, `full`).
 */

type Answer = {
  status: number
  committed: boolean
  refusal?: { code: string; message?: string; issues?: { path: (string | number)[]; message: string }[] }
}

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
})

function sidOf(res: Response): string | null {
  return res.headers.get('set-cookie')?.match(/stator_sid=([^;]+)/)?.[1] ?? null
}

/** Register a party the way the page does: the form is only there while the
 *  desk is `open`, so a desk showing its last registration is sent back first. */
async function register(
  sid: string,
  fields: { name: string; email: string; seats: number; ticket?: string; updates?: boolean },
): Promise<Answer> {
  await send(sid, { type: 'ANOTHER' })
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /',
        Cookie: `stator_sid=${sid}`,
      },
      body: JSON.stringify({
        machine: 'DeskMachine',
        event: { type: 'REGISTER', ticket: 'general', ...fields },
      }),
    }),
  )
  return { status: res.status, ...((await res.json()) as Omit<Answer, 'status'>) }
}

async function send(sid: string, event: object): Promise<Answer> {
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /',
        Cookie: `stator_sid=${sid}`,
      },
      body: JSON.stringify({ machine: 'DeskMachine', event }),
    }),
  )
  return { status: res.status, ...((await res.json()) as Omit<Answer, 'status'>) }
}

async function sendForPatches(sid: string, event: object): Promise<Answer & { patches: unknown[] }> {
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /',
        Cookie: `stator_sid=${sid}`,
      },
      body: JSON.stringify({ machine: 'DeskMachine', event }),
    }),
  )
  return { status: res.status, ...((await res.json()) as Omit<Answer, 'status'> & { patches: unknown[] }) }
}

/** Post the edit form the way a browser does: text fields, and a checkbox
 *  that is sent only when it is checked. */
async function save(
  sid: string,
  rid: string,
  fields: { name: string; email: string; seats: string; ticket: string; updates?: 'on' },
): Promise<Answer & { directives?: { type: string; to?: string }[] }> {
  const res = await app.fetch(
    new Request(`http://test/edit/${rid}/save`, {
      method: 'POST',
      headers: { Accept: 'application/json', Cookie: `stator_sid=${sid}` },
      body: new URLSearchParams(fields),
    }),
  )
  return { status: res.status, ...((await res.json()) as Omit<Answer, 'status'>) }
}

async function page(sid: string): Promise<string> {
  const res = await app.fetch(
    new Request('http://test/', { headers: { Cookie: `stator_sid=${sid}` } }),
  )
  return res.text()
}

describe('the desk over the wire', () => {
  let sid: string

  before(async () => {
    sid = sidOf(await app.fetch(new Request('http://test/')))!
  })

  it('registers a clean party and the roster shows it', async () => {
    const r = await register(sid, {
      name: 'Ada Lovelace',
      email: 'ada@lovelace.dev',
      seats: 2,
      updates: true,
    })
    assert.equal(r.committed, true)
    const html = await page(sid)
    assert.ok(html.includes('Ada Lovelace'))
    // The desk moved to `registered`, so the page shows that in place of the form.
    assert.ok(html.includes("You're on the list."))
    assert.ok(!html.includes('aria-label="Registration form"'))
  })

  it('going back to open puts an empty form on the page again', async () => {
    assert.equal((await send(sid, { type: 'ANOTHER' })).committed, true)
    const html = await page(sid)
    assert.ok(html.includes('aria-label="Registration form"'))
    assert.ok(!html.includes("You're on the list."))
  })

  it("renders the ticket catalog from the form's own imports, not a prop", async () => {
    // <RegForm /> takes no tickets prop: the component imports TICKETS itself.
    await send(sid, { type: 'ANOTHER' })
    const html = await page(sid)
    for (const t of ['general', 'student', 'vip']) {
      assert.ok(html.includes(`value="${t}"`))
      assert.ok(html.includes(`>${t}</option>`))
    }
  })

  it('refuses a duplicate email — committed: false, roster unchanged', async () => {
    const r = await register(sid, { name: 'Also Ada', email: 'ADA@lovelace.dev', seats: 1 })
    assert.equal(r.committed, false)
    assert.equal(r.status, 422)
    assert.deepStrictEqual(r.refusal, {
      code: 'duplicate',
      source: 'guard',
      issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
    })
    assert.match(await page(sid), /Ada/)
    assert.doesNotMatch(await page(sid), /Also Ada/)
  })

  it('refuses a shape-invalid registration the browser rules would also catch', async () => {
    const r = await register(sid, { name: 'X', email: 'not-an-email', seats: 0 })
    assert.equal(r.committed, false)
    assert.equal(r.status, 422)
    assert.equal(r.refusal?.code, 'invalid')
    assert.deepStrictEqual(
      r.refusal?.issues?.map((i) => i.path),
      [['name'], ['email'], ['seats']],
    )
  })

  it('resizes a party within capacity', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]
    assert.ok(rid)
    const r = await send(sid, { type: 'SET_SEATS', id: rid, seats: 4 })
    assert.equal(r.committed, true)
  })

  it('fills to capacity, then sells out', async () => {
    // Ada holds 4 of 24; three 6-seat parties take it to 22, a 2-seat party
    // to 24, and the desk refuses everything after.
    for (let i = 0; i < 3; i++) {
      const r = await register(sid, { name: `Party ${i}`, email: `p${i}@x.dev`, seats: 6 })
      assert.equal(r.committed, true)
    }
    assert.equal((await register(sid, { name: 'Last Two', email: 'last@x.dev', seats: 2 })).committed, true)
    const late = await register(sid, { name: 'Too Late', email: 'late@x.dev', seats: 1 })
    assert.equal(late.committed, false)
    assert.equal(late.status, 422)
    assert.deepStrictEqual(late.refusal, {
      code: 'full',
      source: 'guard',
      message: 'Not enough seats are left for a party that size.',
    })
    assert.ok((await page(sid)).includes('sold out'))
    // Growing a party past capacity is refused the same way.
    const rid = (await page(sid)).match(/rid="([a-z0-9]+)"/)?.[1]!
    const grow = await send(sid, { type: 'SET_SEATS', id: rid, seats: 6 })
    assert.equal(grow.status, 422)
    assert.equal(grow.refusal?.code, 'full')
  })

  it('removing a party frees its seats', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    assert.equal((await send(sid, { type: 'REMOVE', id: rid })).committed, true)
    const r = await register(sid, { name: 'Waitlist Win', email: 'win@x.dev', seats: 1 })
    assert.equal(r.committed, true)
  })

  it('saving an edit amends the roster and goes back to the desk; onto a taken email it refuses', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    const renamed = { name: 'Renamed Party', email: 'renamed@x.dev', seats: '1', ticket: 'vip' }
    const ok = await save(sid, rid, { ...renamed, updates: 'on' })
    assert.equal(ok.status, 200)
    assert.deepStrictEqual(ok.directives, [{ type: 'navigate', to: '/' }])
    const after = await page(sid)
    assert.ok(after.includes('Renamed Party'))
    // Checkbox pre-fill is a server-rendered `checked` attribute like any
    // other — the opt-in from the update shows on the edit page.
    const editPage = await (
      await app.fetch(
        new Request(`http://test/edit/${rid}`, { headers: { Cookie: `stator_sid=${sid}` } }),
      )
    ).text()
    assert.match(editPage, /name="updates"[^>]*checked/)
    // And the opt-OUT round trip: an unchecked box is not sent, and the box
    // renders UNCHECKED (the checked attribute must be able to disappear).
    await save(sid, rid, renamed)
    const optedOut = await (
      await app.fetch(
        new Request(`http://test/edit/${rid}`, { headers: { Cookie: `stator_sid=${sid}` } }),
      )
    ).text()
    assert.doesNotMatch(optedOut, /name="updates"[^>]*checked/)
    // Amending onto ANOTHER attendee's email: the desk's guard refuses, and
    // the route passes the refusal back as the answer to the form.
    const bad = await save(sid, rid, { ...renamed, email: 'win@x.dev' }) // Waitlist Win's email
    assert.equal(bad.committed, false)
    assert.equal(bad.status, 422)
    assert.equal(bad.refusal?.code, 'duplicate')
    assert.deepStrictEqual(bad.refusal?.issues?.[0]?.path, ['email'])
    // A field the schema rejects is refused the same way, before the desk is asked.
    const short = await save(sid, rid, { ...renamed, name: 'X', seats: '0' })
    assert.equal(short.status, 422)
    assert.deepStrictEqual(
      short.refusal?.issues?.map((i) => i.path),
      [['name'], ['seats']],
    )
  })

  it('the edit route renders the form pre-filled by a full server render', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    const res = await app.fetch(
      new Request(`http://test/edit/${rid}`, { headers: { Cookie: `stator_sid=${sid}` } }),
    )
    assert.equal(res.status, 200)
    const editPage = await res.text()
    assert.ok(editPage.includes('Edit registration'))
    assert.match(editPage, /value="[^"]+"/) // server-rendered pre-fill
    assert.ok(editPage.includes('save changes'))
    // The form posts to its save route, and the page runtime sends it.
    assert.ok(editPage.includes(`action="/edit/${rid}/save"`))
    assert.ok(editPage.includes('data-stator-enhance'))
  })

  it('the register form is bound to REGISTER and marks where its answers go', async () => {
    await send(sid, { type: 'ANOTHER' })
    const html = await page(sid)
    assert.ok(html.includes('&quot;type&quot;:&quot;REGISTER&quot;'))
    assert.ok(html.includes('data-stator-error-for="email"'))
    assert.ok(html.includes('data-stator-error-form'))
    // No island: the form needs no client module of its own.
    assert.ok(!html.includes('<reg-form'))
  })

  it('the edit route 404s for an unknown id', async () => {
    const res = await app.fetch(
      new Request('http://test/edit/nope', { headers: { Cookie: `stator_sid=${sid}` } }),
    )
    assert.equal(res.status, 404)
    assert.ok((await res.text()).includes('No such registration'))
  })

  it('an edit shows in the row itself: name, email, ticket and seats', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    const r = await save(sid, rid, { name: 'Live Row', email: 'live-row@x.dev', seats: '2', ticket: 'vip' })
    assert.equal(r.status, 200)
    const after = await page(sid)
    assert.ok(after.includes('Live Row'))
    assert.ok(after.includes('Edit Live Row'))
    assert.ok(after.includes('live-row@x.dev'))
    assert.ok(after.includes('data-ticket="vip"'))
  })

  it('a page cannot send UPDATE as an event: no form on it offers one', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    const r = await send(sid, { type: 'UPDATE', id: rid, name: 'Forged', email: 'f@x.dev', seats: 1, ticket: 'vip' })
    assert.equal(r.status, 403)
  })

  it('refuses fields of the wrong type without an error: a 422 naming the field', async () => {
    for (const [event, field] of [
      [{ type: 'REGISTER', name: 1, email: 'typed@x.dev', seats: 1, ticket: 'general' }, 'name'],
      [{ type: 'REGISTER', name: 'Typed', email: {}, seats: 1, ticket: 'general' }, 'email'],
      [{ type: 'REGISTER', name: 'Typed', email: 'typed@x.dev', seats: '1', ticket: 'general' }, 'seats'],
      [{ type: 'SET_SEATS', id: {}, seats: 2 }, 'id'],
    ] as const) {
      const r = await sendForPatches(sid, event)
      const label = JSON.stringify(event)
      assert.equal(r.committed, false, label)
      assert.equal(r.status, 422, label)
      assert.equal(r.refusal?.code, 'invalid', label)
      assert.deepStrictEqual(r.refusal?.issues?.map((i) => i.path), [[field]], label)
      assert.deepStrictEqual(r.patches, [], label)
    }
  })

  it('a stale edit of a removed row is a bare refusal: 200, no reason', async () => {
    const r = await send(sid, { type: 'SET_SEATS', id: 'gone1234', seats: 2 })
    assert.equal(r.status, 200)
    assert.equal(r.committed, false)
    assert.equal(r.refusal, undefined)
  })

  it('the roster row shows the id — the visible mapping to the edit URL', async () => {
    const html = await page(sid)
    const rid = html.match(/rid="([a-z0-9]+)"/)?.[1]!
    assert.ok(html.includes(`<code`))
    assert.ok(html.includes(`>${rid}</code>`))
    assert.ok(html.includes(`href="/edit/${rid}"`))
  })
})

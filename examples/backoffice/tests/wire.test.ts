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

async function send(cookie: string, event: object) {
  const res = await app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /customers/new', Cookie: cookie },
      body: JSON.stringify({ machine: 'EditorMachine', event }),
    }),
  )
  const body = (await res.json()) as { committed?: boolean; refusal?: { code: string; message?: string } }
  return { status: res.status, ...body }
}

/** The editor's outcome as the new-customer page shows it, once the write in
 *  flight has reported. */
async function outcome(cookie: string): Promise<{ kind: string; field?: string; did?: string }> {
  for (let i = 0; i < 100; i++) {
    const html = await (await page(cookie, '/customers/new')).text()
    const raw = html.match(/data-outcome="([^"]*)"/)?.[1]
    assert.ok(raw, 'the page carries the outcome')
    const value = JSON.parse(raw.replaceAll('&quot;', '"'))
    if (value.kind !== 'saving') return value
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('the write never reported')
}

const fields = { name: 'Wire Test', email: 'wire@test.example', plan: 'team', seats: 3, active: true }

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
    const html = await (await page(cookie, '/?q=hopper&sort=seats&dir=desc')).text()
    assert.match(html, /\d+ customers · page 1 of \d+/)
    assert.match(html, /aria-sort="descending"/)
    const names = [...html.matchAll(/href="\/customers\/\d+"[^>]*>([^<]+)<\/a>/g)].map((m) => m[1])
    assert.ok(names.length > 0 && names.every((n) => /hopper/i.test(n!)))
    assert.doesNotMatch(html, /New customer/, 'a viewer is not offered the new-customer page')

    const second = await (await page(cookie, '/?page=2')).text()
    assert.match(second, /240 customers · page 2 of 12/)
    assert.match(second, /rel="prev"/)
  })
})

describe('an edit page', () => {
  it('starts the form from the row, and says so when the id has no customer', async () => {
    const cookie = await signIn('admin@example.test')
    const found = await (await page(cookie, '/customers/3')).text()
    assert.match(found, /<customer-form cid="3"/)
    assert.match(found, /name="email"[^>]*value="alan\.knuth\.3@fable\.example"/)

    const missing = await page(cookie, '/customers/99999')
    assert.equal(missing.status, 404)
    assert.match(await missing.text(), /No customer has that id\./)
  })
})

describe('a write', () => {
  it('is refused for a viewer, with the reason', async () => {
    const cookie = await signIn('viewer@example.test')
    const answer = await send(cookie, { type: 'CREATE', ...fields })
    assert.equal(answer.status, 422)
    assert.equal(answer.committed, false)
    assert.equal(answer.refusal?.code, 'forbidden')
  })

  it('creates a customer, reports an email the database refused, and deletes', async () => {
    const cookie = await signIn('admin@example.test')

    const created = await send(cookie, { type: 'CREATE', ...fields })
    assert.equal(created.committed, true)
    assert.deepStrictEqual(await outcome(cookie), { kind: 'done', did: 'created', id: 241, name: 'Wire Test' })
    assert.match(await (await page(cookie, '/?q=wire@test')).text(), /Wire Test was created\./)

    // The same email again passes the guard, which cannot know, and is
    // refused by the unique index when the effect writes.
    const again = await send(cookie, { type: 'CREATE', ...fields })
    assert.equal(again.committed, true)
    assert.deepStrictEqual(await outcome(cookie), {
      kind: 'problem',
      field: 'email',
      message: 'Another customer already has that email.',
    })

    assert.equal((await send(cookie, { type: 'DELETE', id: 241 })).committed, true)
    assert.equal((await outcome(cookie)).did, 'deleted')
    assert.match(await (await page(cookie, '/?q=wire@test')).text(), /No customers match that search\./)
  })

  it('refuses a payload that is the wrong shape before any guard runs', async () => {
    const cookie = await signIn('admin@example.test')
    const answer = await send(cookie, { type: 'CREATE', ...fields, seats: 0, email: 'nope' })
    assert.equal(answer.status, 422)
    assert.equal(answer.refusal?.code, 'invalid')
  })
})

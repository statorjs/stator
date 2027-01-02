import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

process.env.BACKOFFICE_DB = 'memory://'

const { closeDatabase } = await import('../lib/db.ts')
const customers = await import('../lib/customers.ts')
const { authenticate } = await import('../lib/staff.ts')
const { recentAudit } = await import('../lib/audit.ts')
const { sql } = await import('../lib/db.ts')
const { DEMO_PASSWORD } = await import('../lib/seed.ts')

const fields = { name: 'New Customer', email: 'new@customer.example', plan: 'team', seats: 4, active: true } as const

before(async () => {
  await closeDatabase()
})
after(async () => {
  await closeDatabase()
})

const ORG = 'northwind'
/** The id of a seeded person. Every write is made by someone. */
const idOf = async (email: string) =>
  (await sql<{ id: number }>`select id from staff where email = ${email}`)[0]!.id
const list = async (query: Record<string, string>, org = ORG) =>
  customers.pageOf(await customers.orgCustomers(org), customers.parseListQuery(query))

describe('the customers table', () => {
  it('holds each organisation its own customers', async () => {
    assert.equal((await customers.orgCustomers('northwind')).length, 240)
    assert.equal((await customers.orgCustomers('umbra')).length, 36)
    assert.equal((await customers.orgCustomers('nobody')).length, 0)
  })

  it('pages through an organisation in name order', async () => {
    const first = await list({})
    assert.equal(first.total, 240)
    assert.equal(first.pages, 12)
    assert.equal(first.rows.length, customers.PAGE_SIZE)
    const names = first.rows.map((r) => r.name)
    assert.deepStrictEqual(
      names,
      [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
    )

    const last = await list({ page: '99' })
    assert.equal(last.page, 12, 'a page past the end is the last page')
  })

  it('searches name and email, and sorts by a listed column only', async () => {
    const hits = await list({ q: 'hopper', sort: 'seats', dir: 'desc' })
    assert.ok(hits.total > 0 && hits.total < 240)
    assert.ok(hits.rows.every((r) => /hopper/i.test(r.name + r.email)))
    const seats = hits.rows.map((r) => r.seats)
    assert.deepStrictEqual(seats, [...seats].sort((a, b) => b - a))

    assert.equal(customers.parseListQuery({ sort: 'pass_hash; drop table customers' }).sort, 'name')
    assert.equal((await list({ q: '%' })).total, 0, 'a % in the search matches a % and nothing else')
  })

  it('inserts, updates and deletes a row, and reports what the database refused', async () => {
    const ADA = await idOf('admin@example.test')
    const made = await customers.insertCustomer(ORG, ADA, fields)
    assert.ok(made.ok)
    assert.equal(made.row?.email, fields.email)
    assert.deepStrictEqual(await customers.insertCustomer(ORG, ADA, fields), {
      ok: false,
      reason: 'email-taken',
    })

    const changed = await customers.updateCustomer(ORG, ADA, made.id, 1, { ...fields, seats: 9 })
    assert.ok(changed.ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.seats, 9)
    assert.equal(changed.row?.version, 2)

    // An edit made from the version before is refused, and changes nothing.
    assert.deepStrictEqual(await customers.updateCustomer(ORG, ADA, made.id, 1, fields), {
      ok: false,
      reason: 'stale',
    })
    assert.equal((await customers.getCustomer(ORG, made.id))?.seats, 9)

    const other = await list({})
    assert.deepStrictEqual(
      await customers.updateCustomer(ORG, ADA, made.id, 2, { ...fields, email: other.rows[0]!.email }),
      { ok: false, reason: 'email-taken' },
    )

    assert.ok((await customers.toggleActive(ORG, ADA, made.id)).ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.active, false)
    assert.ok((await customers.adjustSeats(ORG, ADA, made.id, 1, 10)).ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.seats, 10)
    assert.ok((await customers.adjustSeats(ORG, ADA, made.id, 1, 10)).ok)
    assert.equal(
      (await customers.getCustomer(ORG, made.id))?.seats,
      10,
      'seats stop at the most a customer may hold',
    )

    // Another organisation's id finds no row, to read or to write.
    assert.equal(await customers.getCustomer('umbra', made.id), undefined)
    const UMA = await idOf('admin@umbra.test')
    assert.deepStrictEqual(await customers.toggleActive('umbra', UMA, made.id), {
      ok: false,
      reason: 'gone',
    })
    assert.deepStrictEqual(await customers.deleteCustomer('umbra', UMA, made.id), {
      ok: false,
      reason: 'gone',
    })

    assert.ok((await customers.deleteCustomer(ORG, ADA, made.id)).ok)
    assert.deepStrictEqual(await customers.deleteCustomer(ORG, ADA, made.id), {
      ok: false,
      reason: 'gone',
    })
    assert.deepStrictEqual(await customers.updateCustomer(ORG, ADA, made.id, 1, fields), {
      ok: false,
      reason: 'gone',
    })
  })

  it('asks the staff table who may write, whatever a session believes', async () => {
    const ADA = await idOf('admin@example.test')
    const VIC = await idOf('viewer@example.test')
    const UMA = await idOf('admin@umbra.test')
    const forbidden = { ok: false, reason: 'forbidden' }
    const mine = { ...fields, email: 'asked@customer.example' }

    // A viewer, an admin of another organisation, and nobody at all.
    assert.deepStrictEqual(await customers.insertCustomer(ORG, VIC, mine), forbidden)
    assert.deepStrictEqual(await customers.insertCustomer(ORG, UMA, mine), forbidden)
    assert.deepStrictEqual(await customers.insertCustomer(ORG, 0, mine), forbidden)
    assert.equal((await list({ q: 'asked@' })).total, 0)

    // An admin who has been demoted since signing in still holds the old
    // claims. The write does not go by them.
    await sql`update staff set role = 'viewer' where id = ${ADA}`
    try {
      assert.deepStrictEqual(await customers.insertCustomer(ORG, ADA, mine), forbidden)
      assert.deepStrictEqual(await customers.adjustSeats(ORG, ADA, 1, 1, 10), forbidden)
    } finally {
      await sql`update staff set role = 'admin' where id = ${ADA}`
    }
  })

  it('writes the audit row with the change, and none for a change that was refused', async () => {
    const ADA = await idOf('admin@example.test')
    const mine = { ...fields, email: 'audited@customer.example', name: 'Audited Customer' }
    const made = await customers.insertCustomer(ORG, ADA, mine)
    assert.ok(made.ok)
    assert.equal(made.entry?.what, 'created Audited Customer (4 seats)')
    assert.equal(made.entry?.who, 'Ada Admin')
    assert.equal((await recentAudit(ORG))[0]?.id, made.entry?.id)

    // The email is taken, so the insert fails and the transaction keeps nothing.
    const before = (await recentAudit(ORG)).length
    assert.equal((await customers.insertCustomer(ORG, ADA, mine)).ok, false)
    assert.equal((await recentAudit(ORG)).length, before)
    assert.equal((await recentAudit('umbra')).some((e) => /Audited/.test(e.what)), false)
  })
})

describe('signing in', () => {
  it('knows a seeded person by their password, and nobody else', async () => {
    const ada = await authenticate('Admin@Example.test', DEMO_PASSWORD)
    assert.deepStrictEqual(ada && { name: ada.name, role: ada.role }, { name: 'Ada Admin', role: 'admin' })
    assert.equal(await authenticate('admin@example.test', 'wrong'), undefined)
    assert.equal(await authenticate('nobody@example.test', DEMO_PASSWORD), undefined)
  })
})

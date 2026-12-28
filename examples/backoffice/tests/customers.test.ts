import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

process.env.BACKOFFICE_DB = 'memory://'

const { closeDatabase } = await import('../lib/db.ts')
const customers = await import('../lib/customers.ts')
const { authenticate } = await import('../lib/staff.ts')
const { DEMO_PASSWORD } = await import('../lib/seed.ts')

const fields = { name: 'New Customer', email: 'new@customer.example', plan: 'team', seats: 4, active: true } as const

before(async () => {
  await closeDatabase()
})
after(async () => {
  await closeDatabase()
})

const ORG = 'northwind'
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
    const made = await customers.insertCustomer(ORG, fields)
    assert.ok(made.ok)
    assert.equal(made.row?.email, fields.email)
    assert.deepStrictEqual(await customers.insertCustomer(ORG, fields), {
      ok: false,
      reason: 'email-taken',
    })

    const changed = await customers.updateCustomer(ORG, made.id, { ...fields, seats: 9 })
    assert.ok(changed.ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.seats, 9)

    const other = await list({})
    assert.deepStrictEqual(
      await customers.updateCustomer(ORG, made.id, { ...fields, email: other.rows[0]!.email }),
      { ok: false, reason: 'email-taken' },
    )

    assert.ok((await customers.setActive(ORG, made.id, false)).ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.active, false)
    assert.ok((await customers.adjustSeats(ORG, made.id, 1, 10)).ok)
    assert.equal((await customers.getCustomer(ORG, made.id))?.seats, 10)
    assert.ok((await customers.adjustSeats(ORG, made.id, 1, 10)).ok)
    assert.equal(
      (await customers.getCustomer(ORG, made.id))?.seats,
      10,
      'seats stop at the most a customer may hold',
    )

    // Another organisation's id finds no row, to read or to write.
    assert.equal(await customers.getCustomer('umbra', made.id), undefined)
    assert.deepStrictEqual(await customers.setActive('umbra', made.id, true), {
      ok: false,
      reason: 'gone',
    })
    assert.deepStrictEqual(await customers.deleteCustomer('umbra', made.id), {
      ok: false,
      reason: 'gone',
    })

    assert.ok((await customers.deleteCustomer(ORG, made.id)).ok)
    assert.deepStrictEqual(await customers.deleteCustomer(ORG, made.id), {
      ok: false,
      reason: 'gone',
    })
    assert.deepStrictEqual(await customers.updateCustomer(ORG, made.id, fields), {
      ok: false,
      reason: 'gone',
    })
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

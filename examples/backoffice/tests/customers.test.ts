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

describe('the customers table', () => {
  it('pages through the seeded rows in name order', async () => {
    const first = await customers.listCustomers(customers.parseListQuery({}))
    assert.equal(first.total, 240)
    assert.equal(first.pages, 12)
    assert.equal(first.rows.length, customers.PAGE_SIZE)
    const names = first.rows.map((r) => r.name)
    assert.deepStrictEqual(names, [...names].sort((a, b) => a.localeCompare(b)))

    const last = await customers.listCustomers(customers.parseListQuery({ page: '99' }))
    assert.equal(last.page, 12, 'a page past the end is the last page')
  })

  it('searches name and email, and sorts by a listed column only', async () => {
    const hits = await customers.listCustomers(
      customers.parseListQuery({ q: 'hopper', sort: 'seats', dir: 'desc' }),
    )
    assert.ok(hits.total > 0 && hits.total < 240)
    assert.ok(hits.rows.every((r) => /hopper/i.test(r.name + r.email)))
    const seats = hits.rows.map((r) => r.seats)
    assert.deepStrictEqual(seats, [...seats].sort((a, b) => b - a))

    assert.equal(customers.parseListQuery({ sort: 'pass_hash; drop table customers' }).sort, 'name')
    const literal = await customers.listCustomers(customers.parseListQuery({ q: '%' }))
    assert.equal(literal.total, 0, 'a % in the search matches a % and nothing else')
  })

  it('inserts, updates and deletes a row, and reports what the database refused', async () => {
    const made = await customers.insertCustomer(fields)
    assert.ok(made.ok)
    assert.deepStrictEqual(await customers.insertCustomer(fields), { ok: false, reason: 'email-taken' })

    const changed = await customers.updateCustomer(made.id, { ...fields, seats: 9 })
    assert.ok(changed.ok)
    assert.equal((await customers.getCustomer(made.id))?.seats, 9)

    const other = await customers.listCustomers(customers.parseListQuery({}))
    assert.deepStrictEqual(
      await customers.updateCustomer(made.id, { ...fields, email: other.rows[0]!.email }),
      { ok: false, reason: 'email-taken' },
    )

    assert.ok((await customers.setActive(made.id, false)).ok)
    assert.equal((await customers.getCustomer(made.id))?.active, false)
    assert.ok((await customers.adjustSeats(made.id, 1, 10)).ok)
    assert.equal((await customers.getCustomer(made.id))?.seats, 10)
    assert.ok((await customers.adjustSeats(made.id, 1, 10)).ok)
    assert.equal((await customers.getCustomer(made.id))?.seats, 10, 'seats stop at the most a customer may hold')

    assert.ok((await customers.deleteCustomer(made.id)).ok)
    assert.deepStrictEqual(await customers.deleteCustomer(made.id), { ok: false, reason: 'gone' })
    assert.deepStrictEqual(await customers.updateCustomer(made.id, fields), { ok: false, reason: 'gone' })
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

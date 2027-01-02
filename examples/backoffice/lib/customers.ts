import { type Entry, note } from './audit.ts'
import { isUniqueViolation, sql, type Transaction, transaction } from './db.ts'
import type { CustomerFields, Plan } from './schemas.ts'

/**
 * Every query against the `customers` table. Pages and machines call these
 * functions and never write SQL of their own, so the table has one file that
 * knows its columns. Every customer belongs to an organisation, and every
 * query here names one.
 */

export type Customer = {
  id: number
  name: string
  email: string
  plan: Plan
  seats: number
  active: boolean
  created_at: Date
  /** Counts the row's writes. An edit names the one it was made from, and is
   *  refused when the row has been written since. */
  version: number
}

export const PAGE_SIZE = 20

/** The columns the list can be ordered by. A sort arrives in a URL, so it is
 *  matched against this list before it is used as a column name. */
export const SORTS = ['name', 'email', 'plan', 'seats', 'created_at'] as const
export type Sort = (typeof SORTS)[number]

export type ListQuery = { q: string; sort: Sort; dir: 'asc' | 'desc'; page: number }

/** A list query from a URL's query string. Anything missing or not understood
 *  falls back to the first page by name. */
export function parseListQuery(query: Record<string, string | undefined>): ListQuery {
  const sort = SORTS.find((s) => s === query.sort) ?? 'name'
  const page = Number.parseInt(query.page ?? '', 10)
  return {
    q: (query.q ?? '').trim().slice(0, 80),
    sort,
    dir: query.dir === 'desc' ? 'desc' : 'asc',
    page: Number.isInteger(page) && page > 0 ? page : 1,
  }
}

/** The query string for a list query, leaving out what is already the default. */
export function listHref(query: ListQuery, change: Partial<ListQuery> = {}): string {
  const next = { ...query, ...change }
  const params = new URLSearchParams()
  if (next.q) params.set('q', next.q)
  if (next.sort !== 'name') params.set('sort', next.sort)
  if (next.dir !== 'asc') params.set('dir', next.dir)
  if (next.page !== 1) params.set('page', String(next.page))
  const search = params.toString()
  return search ? `/?${search}` : '/'
}

export type CustomerPage = {
  rows: Customer[]
  total: number
  page: number
  pages: number
}

/**
 * Every customer of one organisation, which is what its machine holds.
 *
 * The whole of one organisation is read into memory, and the list page
 * filters, sorts and pages that copy. It is what lets every open list follow
 * every change with no query. It is sized for an organisation with hundreds
 * of customers, or a few thousand. Past that the search belongs in SQL, with
 * the machine holding the page a person is looking at and not the table.
 */
export function orgCustomers(org: string): Promise<Customer[]> {
  return sql<Customer>`
    select id, name, email, plan, seats, active, created_at, version
    from customers where org = ${org} order by id asc`
}

/**
 * One page of an organisation's customers matching the search, in the asked
 * order. The rows are already in memory, held by the organisation's machine,
 * so this is a filter and a sort and no query. It runs again for each page
 * that shows the list whenever a row changes, which is what moves a row to
 * its new place on a page ordered by the column that changed.
 */
export function pageOf(rows: readonly Customer[], query: ListQuery): CustomerPage {
  const q = query.q.toLowerCase()
  const matching = q
    ? rows.filter((r) => r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q))
    : [...rows]
  const sign = query.dir === 'desc' ? -1 : 1
  const column = query.sort
  matching.sort((a, b) => {
    const x = a[column]
    const y = b[column]
    const order =
      typeof x === 'number' && typeof y === 'number'
        ? x - y
        : x instanceof Date && y instanceof Date
          ? x.getTime() - y.getTime()
          : String(x).localeCompare(String(y), 'en', { sensitivity: 'base' })
    // Rows that compare equal keep one order, by id, whichever way the list runs.
    return order !== 0 ? order * sign : a.id - b.id
  })
  const total = matching.length
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(query.page, pages)
  return { rows: matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total, page, pages }
}

export async function getCustomer(org: string, id: number): Promise<Customer | undefined> {
  const [row] = await sql<Customer>`
    select id, name, email, plan, seats, active, created_at, version
    from customers where id = ${id} and org = ${org}`
  return row
}

/** Why the database did not take a write. `email-taken` is the unique index
 *  on `email` refusing the row, `gone` is an id that no longer has one,
 *  `stale` is an edit made from a version someone has written over since, and
 *  `forbidden` is the database finding that the person is not an admin of this
 *  organisation today. */
export type WriteProblem = 'email-taken' | 'gone' | 'stale' | 'forbidden'

/** What a write came to. One that worked carries the row as it now stands, or
 *  none for a delete, and the audit row written with it. */
export type WriteResult =
  | { ok: true; id: number; name: string; row?: Customer; entry?: Entry }
  | { ok: false; reason: WriteProblem }

/**
 * Whether `by` may change this organisation's customers, asked of the staff
 * table inside the write's own transaction. The machine's guard has already
 * read the role from the session's claims. Claims are a copy made at
 * sign-in, so a person demoted or suspended since still holds the old ones,
 * and this is the check that cannot be stale.
 */
async function isAdmin(tx: Transaction, org: string, by: number): Promise<boolean> {
  const { rows } = await tx.sql`
    select 1 from staff
    where id = ${by} and org = ${org} and role = 'admin' and not suspended`
  return rows.length > 0
}

/** Run one write as `by`: refused unless they are an admin today, and kept
 *  or dropped whole with whatever audit row it writes. */
async function asAdmin(
  org: string,
  by: number,
  write: (tx: Transaction) => Promise<WriteResult>,
): Promise<WriteResult> {
  try {
    return await transaction(async (tx) =>
      (await isAdmin(tx, org, by)) ? write(tx) : { ok: false, reason: 'forbidden' },
    )
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: 'email-taken' }
    throw error
  }
}

// Every write names the organisation, so an id from another one finds no row.

export function insertCustomer(
  org: string,
  by: number,
  fields: CustomerFields,
): Promise<WriteResult> {
  return asAdmin(org, by, async (tx) => {
    const { rows } = await tx.sql<Customer>`
      insert into customers (org, name, email, plan, seats, active)
      values (${org}, ${fields.name}, ${fields.email}, ${fields.plan}, ${fields.seats}, ${fields.active})
      returning id, name, email, plan, seats, active, created_at, version`
    const row = rows[0]!
    const entry = await note(tx, org, by, `created ${row.name} (${row.seats} seats)`)
    return { ok: true, id: row.id, name: row.name, row, entry }
  })
}

/**
 * An edit, made from the version of the row the form was opened with. The
 * database takes it only if the row is still that version, so of two people
 * editing one customer the second to save is refused and told why, and
 * neither write is lost without a word.
 */
export function updateCustomer(
  org: string,
  by: number,
  id: number,
  version: number,
  fields: CustomerFields,
): Promise<WriteResult> {
  return asAdmin(org, by, async (tx) => {
    const { rows } = await tx.sql<Customer>`
      update customers
      set name = ${fields.name}, email = ${fields.email}, plan = ${fields.plan},
          seats = ${fields.seats}, active = ${fields.active}, version = version + 1
      where id = ${id} and org = ${org} and version = ${version}
      returning id, name, email, plan, seats, active, created_at, version`
    const row = rows[0]
    if (!row) return { ok: false, reason: (await exists(tx, org, id)) ? 'stale' : 'gone' }
    const entry = await note(tx, org, by, `updated ${row.name} (${row.seats} seats)`)
    return { ok: true, id, name: row.name, row, entry }
  })
}

export function deleteCustomer(org: string, by: number, id: number): Promise<WriteResult> {
  return asAdmin(org, by, async (tx) => {
    const { rows } = await tx.sql<{ name: string }>`
      delete from customers where id = ${id} and org = ${org} returning name`
    const row = rows[0]
    if (!row) return { ok: false, reason: 'gone' }
    const entry = await note(tx, org, by, `deleted ${row.name}`)
    return { ok: true, id, name: row.name, entry }
  })
}

async function exists(tx: Transaction, org: string, id: number): Promise<boolean> {
  const { rows } = await tx.sql`select 1 from customers where id = ${id} and org = ${org}`
  return rows.length > 0
}

/** Pause a customer that is active, or resume one that is paused. */
export function toggleActive(org: string, by: number, id: number): Promise<WriteResult> {
  return asAdmin(org, by, async (tx) => {
    const { rows } = await tx.sql<Customer>`
      update customers set active = not active, version = version + 1
      where id = ${id} and org = ${org}
      returning id, name, email, plan, seats, active, created_at, version`
    const row = rows[0]
    return row ? { ok: true, id, name: row.name, row } : { ok: false, reason: 'gone' }
  })
}

/** Add or remove seats, kept within what a customer may hold. */
export function adjustSeats(
  org: string,
  by: number,
  id: number,
  change: number,
  max: number,
): Promise<WriteResult> {
  return asAdmin(org, by, async (tx) => {
    const { rows } = await tx.sql<Customer>`
      update customers
      set seats = greatest(1, least(${max}, seats + ${change})), version = version + 1
      where id = ${id} and org = ${org}
      returning id, name, email, plan, seats, active, created_at, version`
    const row = rows[0]
    return row ? { ok: true, id, name: row.name, row } : { ok: false, reason: 'gone' }
  })
}

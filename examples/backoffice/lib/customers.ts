import { isUniqueViolation, sql } from './db.ts'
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

/** Every customer of one organisation, which is what its machine holds. */
export function orgCustomers(org: string): Promise<Customer[]> {
  return sql<Customer>`
    select id, name, email, plan, seats, active, created_at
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
    select id, name, email, plan, seats, active, created_at
    from customers where id = ${id} and org = ${org}`
  return row
}

/** What a write came to. `email-taken` is the unique index on `email`
 *  refusing the row, and `gone` is an id that no longer has one. A write that
 *  worked carries the row as it now stands, for the organisation's machine. */
export type WriteResult =
  | { ok: true; id: number; name: string; row?: Customer }
  | { ok: false; reason: 'email-taken' | 'gone' }


// Every write names the organisation, so an id from another one finds no row.

export async function insertCustomer(org: string, fields: CustomerFields): Promise<WriteResult> {
  try {
    const [row] = await sql<Customer>`
      insert into customers (org, name, email, plan, seats, active)
      values (${org}, ${fields.name}, ${fields.email}, ${fields.plan}, ${fields.seats}, ${fields.active})
      returning id, name, email, plan, seats, active, created_at`
    return { ok: true, id: row!.id, name: fields.name, row: row! }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: 'email-taken' }
    throw error
  }
}

export async function updateCustomer(
  org: string,
  id: number,
  fields: CustomerFields,
): Promise<WriteResult> {
  try {
    const rows = await sql<Customer>`
      update customers
      set name = ${fields.name}, email = ${fields.email}, plan = ${fields.plan},
          seats = ${fields.seats}, active = ${fields.active}
      where id = ${id} and org = ${org}
      returning id, name, email, plan, seats, active, created_at`
    return rows[0]
      ? { ok: true, id, name: fields.name, row: rows[0] }
      : { ok: false, reason: 'gone' }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: 'email-taken' }
    throw error
  }
}

export async function deleteCustomer(org: string, id: number): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`
    delete from customers where id = ${id} and org = ${org} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

/** Pause or resume one customer. */
export async function setActive(org: string, id: number, active: boolean): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`
    update customers set active = ${active} where id = ${id} and org = ${org} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

/** Add or remove seats, kept within what a customer may hold. */
export async function adjustSeats(
  org: string,
  id: number,
  by: number,
  max: number,
): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`
    update customers set seats = greatest(1, least(${max}, seats + ${by}))
    where id = ${id} and org = ${org} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

import { fragment, identifier, isUniqueViolation, sql } from './db.ts'
import type { CustomerFields, Plan } from './schemas.ts'

/**
 * Every query against the `customers` table. Pages and machines call these
 * functions and never write SQL of their own, so the table has one file that
 * knows its columns.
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

/** One page of customers matching the search, in the asked order. */
export async function listCustomers(query: ListQuery): Promise<CustomerPage> {
  // `%` and `_` in the search are matched as themselves.
  const pattern = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
  const matching = query.q
    ? fragment`where name ilike ${pattern} or email ilike ${pattern}`
    : fragment``
  const [count] = await sql<{ n: number }>`select count(*)::int as n from customers ${matching}`
  const total = count?.n ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(query.page, pages)
  const direction = query.dir === 'desc' ? fragment`desc` : fragment`asc`
  const rows = await sql<Customer>`
    select id, name, email, plan, seats, active, created_at
    from customers ${matching}
    order by ${identifier`${query.sort}`} ${direction}, id asc
    limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`
  return { rows, total, page, pages }
}

export async function getCustomer(id: number): Promise<Customer | undefined> {
  const [row] = await sql<Customer>`
    select id, name, email, plan, seats, active, created_at from customers where id = ${id}`
  return row
}

/** What a write came to. `email-taken` is the unique index on `email`
 *  refusing the row, and `gone` is an id that no longer has one. */
export type WriteResult =
  | { ok: true; id: number; name: string }
  | { ok: false; reason: 'email-taken' | 'gone' }

export async function insertCustomer(fields: CustomerFields): Promise<WriteResult> {
  try {
    const [row] = await sql<{ id: number }>`
      insert into customers (name, email, plan, seats, active)
      values (${fields.name}, ${fields.email}, ${fields.plan}, ${fields.seats}, ${fields.active})
      returning id`
    return { ok: true, id: row!.id, name: fields.name }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: 'email-taken' }
    throw error
  }
}

export async function updateCustomer(id: number, fields: CustomerFields): Promise<WriteResult> {
  try {
    const rows = await sql<{ id: number }>`
      update customers
      set name = ${fields.name}, email = ${fields.email}, plan = ${fields.plan},
          seats = ${fields.seats}, active = ${fields.active}
      where id = ${id}
      returning id`
    return rows.length > 0 ? { ok: true, id, name: fields.name } : { ok: false, reason: 'gone' }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: 'email-taken' }
    throw error
  }
}

export async function deleteCustomer(id: number): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`delete from customers where id = ${id} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

/** Pause or resume one customer. */
export async function setActive(id: number, active: boolean): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`
    update customers set active = ${active} where id = ${id} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

/** Add or remove seats, kept within what a customer may hold. */
export async function adjustSeats(id: number, by: number, max: number): Promise<WriteResult> {
  const rows = await sql<{ name: string }>`
    update customers set seats = greatest(1, least(${max}, seats + ${by})) where id = ${id} returning name`
  return rows[0] ? { ok: true, id, name: rows[0].name } : { ok: false, reason: 'gone' }
}

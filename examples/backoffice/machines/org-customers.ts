import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { type Customer, type ListQuery, orgCustomers, pageOf } from '../lib/customers.ts'
import type { StaffClaims } from './staff.ts'

/** An organisation's id, as it is written in the staff and customers tables. */
export const OrgId = v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]*$/))

// Every event here is the server's: what the database has taken, as a flow
// brings it from the admin who wrote it. No browser sends to this machine.
const CustomerEvents = events({
  ROW_WRITTEN: serverOnly<{ row: Customer }>(),
  ROW_REMOVED: serverOnly<{ id: number }>(),
  RELOAD: serverOnly<Record<never, never>>(),
  LOADED: serverOnly<{ rows: Customer[] }>(),
  LOAD_FAILED: serverOnly<Record<never, never>>(),
})
type CustomerEvent = typeof CustomerEvents

/**
 * One organisation's customers, held once for everyone in it who is looking.
 * There is an instance per organisation, named `OrgCustomers.at(org)`.
 *
 * `access` is the whole of who may see an organisation's customers: the
 * session's claims name an organisation, and it must be this one.
 *
 * It is a copy of the table, and it changes only when the table has. Every
 * change is an admin's, made by their own `CustomerEditor` machine, which
 * asks the database and announces what it took. A flow brings that here, and
 * every open list follows. So nothing here waits on the database, and no
 * admin's form holds up anyone else's.
 *
 * Two writes to one row can arrive here in the other order from the one the
 * database took them in. Each row carries its version, and an older one does
 * not replace a newer.
 */
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  events: CustomerEvents,
  // The key is the organisation.
  load: async (org) => ({ state: 'ready', context: { rows: await orgCustomers(org) } }),
  context: { rows: [] as Customer[], failed: false },
  initial: 'loading',
  on: {
    ROW_WRITTEN: (ctx, { row }) => {
      const at = ctx.rows.findIndex((r) => r.id === row.id)
      if (at === -1) ctx.rows.push(row)
      else if (ctx.rows[at]!.version <= row.version) ctx.rows[at] = row
    },
    ROW_REMOVED: (ctx, { id }) => {
      ctx.rows = ctx.rows.filter((r) => r.id !== id)
    },
    RELOAD: { to: 'loading' },
  },
  states: {
    // Entered again when a row action fails, to read the table afresh.
    loading: {
      entry: async (_ctx, meta): Promise<CustomerEvent> => {
        try {
          return { type: 'LOADED', rows: await orgCustomers(meta.key) }
        } catch {
          return { type: 'LOAD_FAILED' }
        }
      },
      on: {
        LOADED: {
          to: 'ready',
          do: (ctx, ev) => {
            ctx.rows = ev.rows
            ctx.failed = false
          },
        },
        LOAD_FAILED: {
          to: 'ready',
          do: (ctx) => {
            ctx.failed = true
          },
        },
      },
    },
    ready: {},
  },
  selectors: {
    /** One page of the list, for a search and an order a page read from its URL. */
    page: (ctx) => (query: ListQuery) => pageOf(ctx.rows, query),
    failed: (ctx) => ctx.failed,
    /** One customer, for the edit page. */
    customer: (ctx) => (id: number) => ctx.rows.find((r) => r.id === id),
  },
})

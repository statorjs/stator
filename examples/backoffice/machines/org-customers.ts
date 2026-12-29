import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import {
  adjustSeats,
  type Customer,
  type ListQuery,
  orgCustomers,
  pageOf,
  setActive,
} from '../lib/customers.ts'
import { CustomerId, MAX_SEATS } from '../lib/schemas.ts'
import type { StaffClaims } from './staff.ts'

/** An organisation's id, as it is written in the staff and customers tables. */
export const OrgId = v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]*$/))

const NOT_ALLOWED = 'Your account can view customers but not change them.'

const CustomerEvents = events({
  /** Add or remove one seat. */
  SEATS: v.object({ id: CustomerId, by: v.picklist([1, -1]) }),
  /** Pause a customer that is active, or resume one that is paused. */
  ACTIVE: v.object({ id: CustomerId }),
  // What the form routes tell the list once the database has taken a write.
  SAVED: serverOnly<{ row: Customer }>(),
  REMOVED: serverOnly<{ id: number }>(),
  LOADED: serverOnly<{ rows: Customer[] }>(),
  LOAD_FAILED: serverOnly<Record<never, never>>(),
  /** A write the database refused or could not take. */
  WRITE_FAILED: serverOnly<Record<never, never>>(),
})
type CustomerEvent = typeof CustomerEvents

/** Run a write, and say nothing when it worked. */
const written = async (write: () => Promise<{ ok: boolean }>): Promise<CustomerEvent | null> => {
  try {
    return (await write()).ok ? null : { type: 'WRITE_FAILED' }
  } catch {
    return { type: 'WRITE_FAILED' }
  }
}

/**
 * One organisation's customers, held once for everyone in it who is looking.
 * There is an instance per organisation, named `OrgCustomers.at(org)`, and it
 * starts when the first of its people opens the list.
 *
 * `access` is the whole of who may see an organisation's customers: the
 * session's claims name an organisation, and it must be this one. It is asked
 * for the page, for its live connection and for every event, so nothing else
 * in the app repeats the check.
 *
 * A change to a row is an event here, sent by the page that shows it. The
 * guard reads who sent it, so a viewer's press is refused where the data is,
 * and the answer goes back to the page that pressed. Every other page showing
 * that customer is sent the cells that changed.
 *
 * The rows are a copy of the table. `load` reads them before the first page
 * that names the instance renders, each change is written through, and a
 * write that fails reads them again.
 */
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  events: CustomerEvents,
  refusals: {} as 'forbidden',
  // Awaited before the first reader's page renders, so nobody is shown an
  // empty list while it fills. The key is the organisation.
  load: async (org) => ({ state: 'ready', context: { rows: await orgCustomers(org) } }),
  context: { rows: [] as Customer[], failed: false },
  initial: 'loading',
  states: {
    // Entered again when a write fails, to read the table afresh.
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
    ready: {
      on: {
        SEATS: {
          when: (ctx, ev, { sender, refuse }) => {
            const who = sender<StaffClaims>()
            if (!who.system && who.claims?.role !== 'admin') {
              return refuse('forbidden', { message: NOT_ALLOWED })
            }
            const row = ctx.rows.find((r) => r.id === ev.id)
            return row !== undefined && row.seats + ev.by >= 1 && row.seats + ev.by <= MAX_SEATS
          },
          do: (ctx, ev) => {
            const row = ctx.rows.find((r) => r.id === ev.id)
            if (row) row.seats += ev.by
          },
          effect: (_ctx, ev, meta) => written(() => adjustSeats(meta.key, ev.id, ev.by, MAX_SEATS)),
        },
        ACTIVE: {
          when: (ctx, ev, { sender, refuse }) => {
            const who = sender<StaffClaims>()
            if (!who.system && who.claims?.role !== 'admin') {
              return refuse('forbidden', { message: NOT_ALLOWED })
            }
            return ctx.rows.some((r) => r.id === ev.id)
          },
          do: (ctx, ev) => {
            const row = ctx.rows.find((r) => r.id === ev.id)
            if (row) row.active = !row.active
          },
          // An effect sees the context as it was committed, so this is the
          // new value.
          effect: (ctx, ev, meta) =>
            written(() =>
              setActive(meta.key, ev.id, ctx.rows.find((r) => r.id === ev.id)?.active ?? true),
            ),
        },
        SAVED: (ctx, ev) => {
          const at = ctx.rows.findIndex((r) => r.id === ev.row.id)
          if (at === -1) ctx.rows.push(ev.row)
          else ctx.rows[at] = ev.row
        },
        REMOVED: (ctx, ev) => {
          ctx.rows = ctx.rows.filter((r) => r.id !== ev.id)
        },
        WRITE_FAILED: { to: 'loading' },
      },
    },
  },
  selectors: {
    /** One page of the list, for a search and an order a page read from its URL. */
    page: (ctx) => (query: ListQuery) => pageOf(ctx.rows, query),
    failed: (ctx) => ctx.failed,
  },
})

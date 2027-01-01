import { browserAllowed, defineMachine, events, type Sender, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import {
  adjustSeats,
  type Customer,
  deleteCustomer,
  insertCustomer,
  type ListQuery,
  orgCustomers,
  pageOf,
  setActive,
  updateCustomer,
  type WriteResult,
} from '../lib/customers.ts'
import type { Entry } from '../lib/audit.ts'
import { CustomerEdit, CustomerFields, CustomerId, MAX_SEATS } from '../lib/schemas.ts'
import type { StaffClaims } from './staff.ts'

/** An organisation's id, as it is written in the staff and customers tables. */
export const OrgId = v.pipe(v.string(), v.regex(/^[a-z][a-z0-9-]*$/))

const NOT_ALLOWED = 'Your account can view customers but not change them.'

/** Why the database did not take a form. */
export type WriteProblem = 'email-taken' | 'gone' | 'forbidden' | 'unreachable'

/** What a form did, for the list to say so. */
export type Did = 'created' | 'updated' | 'deleted'
export type Wrote = { did: Did; id: number; name: string }

/**
 * Where one person's form stands. `on` is the customer it is about, and 0 for
 * the form that adds one. A form is answered at once with `working`. One the
 * database takes is done with, and one it refuses is kept for the form to
 * show why.
 */
export type Write = { on: number; status: 'working' } | { on: number; status: WriteProblem }

const CustomerEvents = events({
  /** Add or remove one seat. */
  SEATS: browserAllowed(v.object({ id: CustomerId, by: v.picklist([1, -1]) })),
  /** Pause a customer that is active, or resume one that is paused. */
  ACTIVE: browserAllowed(v.object({ id: CustomerId })),
  // The three forms.
  CREATE: browserAllowed(CustomerFields),
  SAVE: browserAllowed(CustomerEdit),
  DELETE: browserAllowed(v.object({ id: CustomerId })),
  /** The list page has shown this person's last write and is done with it. */
  DISMISS: browserAllowed(),
  // What the database said to a form, for the person who sent it.
  WROTE: serverOnly<{
    by: number
    did: Did
    id: number
    name: string
    row?: Customer
    entry?: Entry
  }>(),
  WRITE_REFUSED: serverOnly<{ by: number; on: number; problem: WriteProblem }>(),
  LOADED: serverOnly<{ rows: Customer[] }>(),
  LOAD_FAILED: serverOnly<Record<never, never>>(),
  /** A row action the database refused or could not take. */
  WRITE_FAILED: serverOnly<Record<never, never>>(),
})
type CustomerEvent = typeof CustomerEvents

/** The person an event is from. The system is nobody's, and is 0. */
const staffIdOf = (who: Sender<StaffClaims>): number => (who.system ? 0 : (who.claims?.staffId ?? 0))

/** Run a row action's write, and say nothing when it worked. */
const written = async (write: () => Promise<{ ok: boolean }>): Promise<CustomerEvent | null> => {
  try {
    return (await write()).ok ? null : { type: 'WRITE_FAILED' }
  } catch {
    return { type: 'WRITE_FAILED' }
  }
}

/** Run a form's write, and say what the database made of it. */
const answered = async (
  by: number,
  on: number,
  did: Did,
  write: () => Promise<WriteResult>,
): Promise<CustomerEvent> => {
  try {
    const result = await write()
    return result.ok
      ? { type: 'WROTE', by, did, id: result.id, name: result.name, row: result.row, entry: result.entry }
      : { type: 'WRITE_REFUSED', by, on, problem: result.reason }
  } catch {
    return { type: 'WRITE_REFUSED', by, on, problem: 'unreachable' }
  }
}

/**
 * One organisation's customers, held once for everyone in it who is looking.
 * There is an instance per organisation, named `OrgCustomers.at(org)`.
 *
 * `access` is the whole of who may see an organisation's customers: the
 * session's claims name an organisation, and it must be this one. It is asked
 * for a page, for its live connection and for every event, so nothing else
 * in the app repeats the check.
 *
 * Every change to a customer is an event here, and this machine is the only
 * thing that writes the table. A guard reads who sent the event, so a
 * viewer's is refused where the data is. The role it reads is the session's
 * copy, made at sign-in, so the write asks the staff table again in its own
 * transaction, and writes the audit row there too. A row action changes the row at
 * once and writes it after. A form is different, because only the database
 * knows whether an email is taken: the form is answered with `working`, the
 * write runs, and what the database said arrives as a second event. A form
 * it took sends that person's page back to the list.
 *
 * The rows are a copy of the table. `load` reads them before the first page
 * that names the instance renders, and a row action that fails reads them
 * again. An instance nobody is looking at is let go, and `load` brings it
 * back, so what is kept here and not in the table (a form in progress, the
 * last write) does not outlive that.
 */
export default defineMachine({
  name: 'OrgCustomers',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  events: CustomerEvents,
  refusals: {} as 'forbidden',
  // What the database took, for whatever else in the app cares to know.
  emits: {
    CUSTOMER_WRITTEN: {
      // Who wrote it is this machine's to say: it took the form from them.
      // The audit row is the one the database wrote with the change.
      payload: (_ctx, ev: Wrote & { by: number; entry?: Entry }) => ({
        by: ev.by,
        did: ev.did,
        id: ev.id,
        name: ev.name,
        entry: ev.entry,
      }),
    },
  },
  // The key is the organisation.
  load: async (org) => ({ state: 'ready', context: { rows: await orgCustomers(org) } }),
  context: {
    rows: [] as Customer[],
    failed: false,
    /** A form in progress, by the person who sent it. */
    writes: {} as Record<number, Write>,
    /** The last write each person made, until they dismiss it. */
    last: {} as Record<number, Wrote>,
  },
  initial: 'loading',
  // The database answers a form whatever the list is doing by then.
  on: {
    WROTE: {
      do: (ctx, { by, did, id, name, row }) => {
        const at = ctx.rows.findIndex((r) => r.id === id)
        if (did === 'deleted') ctx.rows = ctx.rows.filter((r) => r.id !== id)
        else if (row && at === -1) ctx.rows.push(row)
        else if (row) ctx.rows[at] = row
        delete ctx.writes[by]
        ctx.last[by] = { did, id, name }
      },
      // The page that sent the form goes back to the list. Nobody else who
      // is reading this organisation's customers moves.
      navigate: '/',
      emit: 'CUSTOMER_WRITTEN',
    },
    WRITE_REFUSED: (ctx, ev) => {
      ctx.writes[ev.by] = { on: ev.on, status: ev.problem }
    },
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
    ready: {
      on: {
        SEATS: {
          when: (ctx, ev, { sender, refuse }) => {
            if (!mayWrite(sender())) return refuse('forbidden', { message: NOT_ALLOWED })
            const row = ctx.rows.find((r) => r.id === ev.id)
            return row !== undefined && row.seats + ev.by >= 1 && row.seats + ev.by <= MAX_SEATS
          },
          do: (ctx, ev) => {
            const row = ctx.rows.find((r) => r.id === ev.id)
            if (row) row.seats += ev.by
          },
          effect: (_ctx, ev, meta) =>
            written(() => adjustSeats(meta.key, staffIdOf(meta.sender()), ev.id, ev.by, MAX_SEATS)),
        },
        ACTIVE: {
          when: (ctx, ev, { sender, refuse }) => {
            if (!mayWrite(sender())) return refuse('forbidden', { message: NOT_ALLOWED })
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
              setActive(
                meta.key,
                staffIdOf(meta.sender()),
                ev.id,
                ctx.rows.find((r) => r.id === ev.id)?.active ?? true,
              ),
            ),
        },
        CREATE: {
          when: (ctx, _ev, helpers) => mayStart(ctx.writes, helpers),
          do: (ctx, _ev, { sender }) => {
            ctx.writes[staffIdOf(sender())] = { on: 0, status: 'working' }
          },
          effect: (_ctx, fields, meta) =>
            answered(staffIdOf(meta.sender()), 0, 'created', () =>
              insertCustomer(meta.key, staffIdOf(meta.sender()), fields),
            ),
        },
        SAVE: {
          when: (ctx, _ev, helpers) => mayStart(ctx.writes, helpers),
          do: (ctx, ev, { sender }) => {
            ctx.writes[staffIdOf(sender())] = { on: ev.id, status: 'working' }
          },
          effect: (_ctx, { id, ...fields }, meta) =>
            answered(staffIdOf(meta.sender()), id, 'updated', () =>
              updateCustomer(meta.key, staffIdOf(meta.sender()), id, fields),
            ),
        },
        DELETE: {
          when: (ctx, _ev, helpers) => mayStart(ctx.writes, helpers),
          do: (ctx, ev, { sender }) => {
            ctx.writes[staffIdOf(sender())] = { on: ev.id, status: 'working' }
          },
          effect: (_ctx, { id }, meta) =>
            answered(staffIdOf(meta.sender()), id, 'deleted', () =>
              deleteCustomer(meta.key, staffIdOf(meta.sender()), id),
            ),
        },
        DISMISS: (ctx, _ev, { sender }) => {
          delete ctx.last[staffIdOf(sender())]
        },
        WRITE_FAILED: { to: 'loading' },
      },
    },
  },
  selectors: {
    /** One page of the list, for a search and an order a page read from its URL. */
    page: (ctx) => (query: ListQuery) => pageOf(ctx.rows, query),
    failed: (ctx) => ctx.failed,
    /** One customer, for the edit page. */
    customer: (ctx) => (id: number) => ctx.rows.find((r) => r.id === id),
    /** Where a person's form about a customer stands. `on` is 0 for the form
     *  that adds one. */
    write:
      (ctx) =>
      (staffId: number, on: number): 'none' | 'working' | WriteProblem => {
        const write = ctx.writes[staffId]
        return write?.on === on ? write.status : 'none'
      },
    /** The last write a person made, for the list to say so. */
    last: (ctx) => (staffId: number) => ctx.last[staffId],
  },
})

/** An admin. `access` has already said which organisation. A write is made
 *  by a person, whose id goes into the audit row, so the app's own code is
 *  not let through here. */
function mayWrite(who: Sender<StaffClaims>): boolean {
  return !who.system && who.claims?.role === 'admin'
}

/** A form may start when an admin sent it and has no other form under way. */
function mayStart(
  writes: Record<number, Write>,
  {
    sender,
    refuse,
  }: {
    sender: () => Sender<StaffClaims>
    refuse: (code: 'forbidden', detail?: { message?: string }) => false
  },
): boolean {
  const who = sender()
  if (who.system || who.claims?.role !== 'admin') {
    return refuse('forbidden', { message: NOT_ALLOWED })
  }
  return writes[who.claims.staffId]?.status !== 'working'
}

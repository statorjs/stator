import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import type { Entry } from '../lib/audit.ts'
import {
  adjustSeats,
  type Customer,
  deleteCustomer,
  insertCustomer,
  toggleActive,
  updateCustomer,
  type WriteProblem,
  type WriteResult,
} from '../lib/customers.ts'
import { CustomerEdit, CustomerFields, CustomerId, MAX_SEATS } from '../lib/schemas.ts'
import OrgCustomers from './org-customers.ts'
import type { StaffClaims } from './staff.ts'

/** What a form did, for the list to say so. */
export type Did = 'created' | 'updated' | 'deleted'

/** What the person asked for, kept while the database is asked. `on` is the
 *  customer it is about, and 0 for a new one. */
type Asked =
  | { did: 'created'; on: 0; fields: Fields }
  | { did: 'updated'; on: number; version: number; fields: Fields }
  | { did: 'deleted'; on: number }

type Fields = v.InferOutput<typeof CustomerFields>

type EditorContext = {
  asked: Asked | null
  /** Why the database refused the last form, and which customer it was about. */
  refused: { on: number; problem: WriteProblem | 'unreachable' } | null
  /** The last form the database took, for the list to say so until dismissed. */
  last: { did: Did; name: string } | null
}

const EditorEvents = events({
  CREATE: browserAllowed(CustomerFields),
  SAVE: browserAllowed(CustomerEdit),
  DELETE: browserAllowed(v.object({ id: CustomerId })),
  SEATS: browserAllowed(v.object({ id: CustomerId, by: v.picklist([1, -1]) })),
  ACTIVE: browserAllowed(v.object({ id: CustomerId })),
  DISMISS: browserAllowed(),
  // What the database said.
  WROTE: serverOnly<{ did: Did; id: number; name: string; row?: Customer; entry?: Entry }>(),
  WRITE_REFUSED: serverOnly<{ problem: WriteProblem | 'unreachable' }>(),
  ROW_WRITTEN: serverOnly<{ row: Customer }>(),
  ROW_FAILED: serverOnly<Record<never, never>>(),
})
type EditorEvent = typeof EditorEvents

/** The admin whose machine this is, as the claims name them. */
const me = (claims: () => StaffClaims | undefined) => {
  const who = claims()
  return { org: who?.org ?? '', by: who?.staffId ?? 0 }
}

const GONE = 'That customer no longer exists. Someone else may have deleted it.'
const BUSY = 'Your last change is still being saved. Try again in a moment.'

/** Ask the database, and say what it made of it. */
const asked = async (write: () => Promise<WriteResult>, did: Did): Promise<EditorEvent> => {
  try {
    const result = await write()
    return result.ok
      ? { type: 'WROTE', did, id: result.id, name: result.name, row: result.row, entry: result.entry }
      : { type: 'WRITE_REFUSED', problem: result.reason }
  } catch {
    return { type: 'WRITE_REFUSED', problem: 'unreachable' }
  }
}

/** A row action's write. What it wrote is told to everyone's list. */
const rowAction = async (write: () => Promise<WriteResult>): Promise<EditorEvent> => {
  try {
    const result = await write()
    return result.ok && result.row ? { type: 'ROW_WRITTEN', row: result.row } : { type: 'ROW_FAILED' }
  } catch {
    return { type: 'ROW_FAILED' }
  }
}

/**
 * One admin's changes to their organisation's customers. A session machine,
 * so each admin has their own, and only a session whose claims say admin is
 * handed one: a viewer's page cannot name it and a viewer's browser cannot
 * send to it. Nothing in this chart checks the role again.
 *
 * A form is asked of the database from the `saving` state's entry effect, so
 * what this admin is waiting for is a state. It holds only this admin's
 * second form, and nobody else's. What the database took is announced, and
 * flows tell the organisation's list and its log. What it refused stays
 * here, for this admin's form to show.
 *
 * Its guards read the organisation's list, the one the admin's claims name,
 * so a customer of another organisation, or one that has gone, is refused
 * before anything is written. The database is still the last word: each
 * write asks the staff table whether this person is an admin today, and an
 * edit names the version it was made from.
 */
export default defineMachine({
  name: 'CustomerEditor',
  lifecycle: 'session',
  access: (claims: StaffClaims | undefined) => claims?.role === 'admin',
  // The organisation's list, read by the guards. One copy, whoever reads it.
  peers: (who) => [OrgCustomers.at(who.claims<StaffClaims>()?.org)],
  events: EditorEvents,
  refusals: {} as 'gone' | 'busy',
  emits: {
    /** A form the database took. */
    CUSTOMER_WRITTEN: {
      payload: (_ctx: EditorContext, ev: { did: Did; id: number; row?: Customer; entry?: Entry }) => ({
        did: ev.did,
        id: ev.id,
        row: ev.row,
        entry: ev.entry,
      }),
    },
    /** A row action the database took. */
    ROW_WRITTEN: { payload: (_ctx: EditorContext, ev: { row: Customer }) => ({ row: ev.row }) },
    /** A row action it did not, so the list reads the table again. */
    ROW_FAILED: { payload: () => ({}) },
  },
  context: { asked: null, refused: null, last: null } as EditorContext,
  initial: 'ready',
  // A row action is asked of the database at once, and its answer is told to
  // every list. It is not waited on: a click is not a form.
  on: {
    SEATS: {
      when: (_ctx, ev, { peers, refuse }) => {
        const row = peers.OrgCustomers?.customer(ev.id)
        if (!row) return refuse('gone', { message: GONE })
        return row.seats + ev.by >= 1 && row.seats + ev.by <= MAX_SEATS
      },
      effect: async (_ctx, ev, meta) => {
        const { org, by } = me(() => meta.session?.claims<StaffClaims>())
        return rowAction(() => adjustSeats(org, by, ev.id, ev.by, MAX_SEATS))
      },
    },
    ACTIVE: {
      when: (_ctx, ev, { peers, refuse }) =>
        peers.OrgCustomers?.customer(ev.id) !== undefined || refuse('gone', { message: GONE }),
      effect: async (_ctx, ev, meta) => {
        const { org, by } = me(() => meta.session?.claims<StaffClaims>())
        return rowAction(() => toggleActive(org, by, ev.id))
      },
    },
    ROW_WRITTEN: { emit: 'ROW_WRITTEN' },
    ROW_FAILED: { emit: 'ROW_FAILED' },
    DISMISS: (ctx) => {
      ctx.last = null
    },
  },
  states: {
    ready: {
      on: {
        CREATE: {
          to: 'saving',
          do: (ctx, fields) => {
            ctx.asked = { did: 'created', on: 0, fields }
            ctx.refused = null
          },
        },
        SAVE: {
          when: (_ctx, ev, { peers, refuse }) =>
            peers.OrgCustomers?.customer(ev.id) !== undefined || refuse('gone', { message: GONE }),
          to: 'saving',
          do: (ctx, { id, version, ...fields }) => {
            ctx.asked = { did: 'updated', on: id, version, fields }
            ctx.refused = null
          },
        },
        DELETE: {
          when: (_ctx, ev, { peers, refuse }) =>
            peers.OrgCustomers?.customer(ev.id) !== undefined || refuse('gone', { message: GONE }),
          to: 'saving',
          do: (ctx, { id }) => {
            ctx.asked = { did: 'deleted', on: id }
            ctx.refused = null
          },
        },
      },
    },
    saving: {
      entry: async (ctx, meta): Promise<EditorEvent | null> => {
        const form = ctx.asked
        if (!form) return null
        const { org, by } = me(() => meta.session?.claims<StaffClaims>())
        switch (form.did) {
          case 'created':
            return asked(() => insertCustomer(org, by, form.fields), 'created')
          case 'updated':
            return asked(() => updateCustomer(org, by, form.on, form.version, form.fields), 'updated')
          case 'deleted':
            return asked(() => deleteCustomer(org, by, form.on), 'deleted')
        }
      },
      on: {
        // One form at a time: a second is turned away, with why, while the
        // database answers the first.
        CREATE: { when: (_ctx, _ev, { refuse }) => refuse('busy', { message: BUSY }) },
        SAVE: { when: (_ctx, _ev, { refuse }) => refuse('busy', { message: BUSY }) },
        DELETE: { when: (_ctx, _ev, { refuse }) => refuse('busy', { message: BUSY }) },
        WROTE: {
          to: 'ready',
          do: (ctx, ev) => {
            ctx.asked = null
            ctx.last = { did: ev.did, name: ev.name }
          },
          emit: 'CUSTOMER_WRITTEN',
          navigate: '/',
        },
        WRITE_REFUSED: {
          to: 'ready',
          do: (ctx, ev) => {
            ctx.refused = { on: ctx.asked?.on ?? 0, problem: ev.problem }
            ctx.asked = null
          },
        },
      },
    },
  },
  selectors: {
    /** Whether a form about this customer is with the database. 0 is a new one. */
    saving: (ctx) => (on: number) => ctx.asked?.on === on,
    /** Why the database refused the last form about this customer, if it did. */
    refused: (ctx) => (on: number) => (ctx.refused?.on === on ? ctx.refused.problem : null),
    last: (ctx) => ctx.last,
  },
})

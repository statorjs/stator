import { defineMachine } from '@statorjs/stator/machine'
import { cleanRegistration, registrationIssues, seatsError } from '../lib/rules.ts'
import RosterMachine from './roster.ts'

type DeskContext = Record<string, never>

// The desk holds no context: it is guards + emits, a routing layer. The
// "you're on the list" acknowledgement is view state in the form island's
// client machine, and which attendee is being edited is an address
// (/edit/:id), not machine state.

type DeskEvents =
  | { type: 'REGISTER'; name: string; email: string; seats: number; ticket: string; updates?: boolean }
  | { type: 'UPDATE'; id: string; name: string; email: string; seats: number; ticket: string; updates?: boolean }
  | { type: 'SET_SEATS'; id: string; seats: number }
  | { type: 'REMOVE'; id: string }

/** Why the desk refuses: the payload is wrong (`issues` says where), the
 *  email is already on the roster, or there are not enough seats left. */
type DeskRefusal = 'invalid' | 'duplicate' | 'full'

const DUPLICATE_EMAIL = 'That email is already on the roster.'
const NOT_ENOUGH_SEATS = 'Not enough seats are left for a party that size.'

/**
 * The front desk — per-session. Client events land here; the shared roster
 * picks them up through its subscriptions. REGISTER commits ONLY when every
 * rule passes: the shape rules (the same functions the form ran in the
 * browser) and the truth rules the browser can't know — duplicates and
 * capacity — read live from the roster. A guard that says no says why with
 * `refuse(code, …)`: the dispatch comes back `committed: false` with that
 * refusal (a 422 on the wire), the form shows it, and keeps the visitor's
 * typing. The reason is the answer to one dispatch; the desk stores nothing.
 */
const DeskMachine = defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: {} as DeskEvents,
  refusals: {} as DeskRefusal,
  reads: [RosterMachine],

  emits: {
    REGISTERED: {
      payload: (_ctx: DeskContext, ev: { name: string; email: string; seats: number; ticket: string; updates?: boolean }) => {
        const clean = cleanRegistration(ev)
        // The guard already passed; clean cannot be null here.
        return clean ?? { name: '', email: '', seats: 0, ticket: 'general', updates: false }
      },
    },
    SEATS_CHANGED: {
      payload: (_ctx: DeskContext, ev: { id: string; seats: number }) => ({
        id: ev.id,
        seats: ev.seats,
      }),
    },
    REMOVED: {
      payload: (_ctx: DeskContext, ev: { id: string }) => ({ id: ev.id }),
    },
    UPDATED: {
      payload: (_ctx: DeskContext, ev: { id: string; name: string; email: string; seats: number; ticket: string; updates?: boolean }) => {
        const clean = cleanRegistration(ev)
        return { id: ev.id, ...(clean ?? { name: '', email: '', seats: 0, ticket: 'general', updates: false }) }
      },
    },
  },

  context: {},
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: {
          when: (_ctx, ev, { reads, refuse }) => {
            const clean = cleanRegistration(ev)
            if (!clean) return refuse('invalid', { issues: registrationIssues(ev) })
            const roster = reads.RosterMachine
            if (roster.attendees.some((a) => a.email === clean.email))
              return refuse('duplicate', { issues: [{ path: ['email'], message: DUPLICATE_EMAIL }] })
            if (roster.seatsTaken + clean.seats > roster.capacity)
              return refuse('full', { message: NOT_ENOUGH_SEATS })
            return true
          },
          emit: 'REGISTERED',
        },
        UPDATE: {
          when: (_ctx, ev, { reads, refuse }) => {
            const clean = cleanRegistration(ev)
            const issues = [...idIssues(ev.id), ...(clean ? [] : registrationIssues(ev))]
            if (!clean || issues.length > 0) return refuse('invalid', { issues })
            const roster = reads.RosterMachine
            // A row removed since the page rendered: a stale click with
            // nothing to show, so a bare refusal.
            const current = roster.attendees.find((a) => a.id === ev.id)
            if (!current) return false
            if (roster.attendees.some((a) => a.id !== ev.id && a.email === clean.email))
              return refuse('duplicate', { issues: [{ path: ['email'], message: DUPLICATE_EMAIL }] })
            if (roster.seatsTaken - current.seats + clean.seats > roster.capacity)
              return refuse('full', { message: NOT_ENOUGH_SEATS })
            return true
          },
          emit: 'UPDATED',
        },
        SET_SEATS: {
          when: (_ctx, ev, { reads, refuse }) => {
            const seats = seatsError(ev.seats)
            const issues = [...idIssues(ev.id), ...(seats ? [{ path: ['seats'], message: seats }] : [])]
            if (issues.length > 0) return refuse('invalid', { issues })
            const roster = reads.RosterMachine
            const current = roster.attendees.find((a) => a.id === ev.id)
            if (!current) return false
            if (roster.seatsTaken - current.seats + ev.seats > roster.capacity)
              return refuse('full', { message: NOT_ENOUGH_SEATS })
            return true
          },
          emit: 'SEATS_CHANGED',
        },
        REMOVE: {
          when: (_ctx, ev, helpers) =>
            helpers.reads.RosterMachine.attendees.some((a) => a.id === ev.id),
          emit: 'REMOVED',
        },
      },
    },
  },

  selectors: {},
})

/** An attendee id arrives from the browser as JSON, so its type is checked
 *  like any other field. */
function idIssues(id: unknown): { path: string[]; message: string }[] {
  return typeof id === 'string' ? [] : [{ path: ['id'], message: 'An attendee id is a string.' }]
}

/** The roster's side of the relationship, wired from here — this file
 *  already imports roster.ts for `reads:`, and the reverse import would be a
 *  module cycle (see the note in roster.ts). */
RosterMachine.subscribes.push(
  { from: DeskMachine, event: 'REGISTERED', dispatch: 'RECORD' },
  { from: DeskMachine, event: 'SEATS_CHANGED', dispatch: 'RESIZE' },
  { from: DeskMachine, event: 'REMOVED', dispatch: 'DROP' },
  { from: DeskMachine, event: 'UPDATED', dispatch: 'AMEND' },
)

export default DeskMachine

import { defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { AttendeeId, Registration, Seats } from '../lib/schemas.ts'
import RosterMachine from './roster.ts'

type DeskContext = Record<string, never>

// The desk holds no context: it is guards + emits, a routing layer, with one
// state for "a party was just registered". A refusal is the answer to one
// submit and is shown in the page, and which attendee is being edited is an
// address (/edit/:id), not machine state.

/** Why a guard refuses: the email is already on the roster, or there are not
 *  enough seats left. A payload that fails its schema is refused before any
 *  guard runs, with the code `invalid` and `issues` saying where. */
type DeskRefusal = 'duplicate' | 'full'

const DUPLICATE_EMAIL = 'That email is already on the roster.'
const NOT_ENOUGH_SEATS = 'Not enough seats are left for a party that size.'

/**
 * The front desk — per-session. Client events land here; the shared roster
 * picks them up through its subscriptions. An event commits ONLY when every
 * rule passes, and the rules come in two tiers. The shape rules are the
 * schemas in the `events()` map:
 * Stator runs them before a guard sees the event, so a guard reads a payload
 * that is already the right shape, trimmed and lowercased. The truth rules
 * the browser can't know — duplicates and capacity — are the guards, read
 * live from the roster. Either tier says why it said no: the dispatch comes
 * back `committed: false` with a refusal (a 422 on the wire), the form shows
 * it, and keeps the visitor's typing. The reason is the answer to one
 * dispatch; the desk stores nothing.
 */
const DeskMachine = defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: events({
    REGISTER: Registration,
    UPDATE: v.object({ id: AttendeeId, ...Registration.entries }),
    SET_SEATS: v.object({ id: AttendeeId, seats: Seats }),
    REMOVE: v.object({ id: AttendeeId }),
    ANOTHER: v.object({}),
  }),
  refusals: {} as DeskRefusal,
  peers: [RosterMachine],

  emits: {
    REGISTERED: {
      payload: (_ctx: DeskContext, { name, email, seats, ticket, updates }: Registration) => ({
        name,
        email,
        seats,
        ticket,
        updates,
      }),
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
      payload: (_ctx: DeskContext, { id, name, email, seats, ticket, updates }: Registration & { id: string }) => ({
        id,
        name,
        email,
        seats,
        ticket,
        updates,
      }),
    },
  },

  context: {},
  initial: 'open',
  states: {
    // The register form is on the page.
    open: {
      on: {
        REGISTER: {
          when: (_ctx, ev, { peers, refuse }) => {
            const roster = peers.RosterMachine
            if (roster.attendees.some((a) => a.email === ev.email))
              return refuse('duplicate', { issues: [{ path: ['email'], message: DUPLICATE_EMAIL }] })
            if (roster.seatsTaken + ev.seats > roster.capacity)
              return refuse('full', { message: NOT_ENOUGH_SEATS })
            return true
          },
          to: 'registered',
          emit: 'REGISTERED',
        },
      },
    },
    // What the page shows in place of the form once a party is registered.
    // Going back to `open` renders the form again, empty: what the form does
    // after it is accepted is this chart's to say.
    registered: {
      on: {
        ANOTHER: { to: 'open' },
      },
    },
  },

  // A row is edited, resized and removed whichever state the form is in.
  on: {
    UPDATE: {
      when: (_ctx, ev, { peers, refuse }) => {
        const roster = peers.RosterMachine
        // A row removed since the page rendered: a stale click with
        // nothing to show, so a bare refusal.
        const current = roster.attendees.find((a) => a.id === ev.id)
        if (!current) return false
        if (roster.attendees.some((a) => a.id !== ev.id && a.email === ev.email))
          return refuse('duplicate', { issues: [{ path: ['email'], message: DUPLICATE_EMAIL }] })
        if (roster.seatsTaken - current.seats + ev.seats > roster.capacity)
          return refuse('full', { message: NOT_ENOUGH_SEATS })
        return true
      },
      emit: 'UPDATED',
    },
    SET_SEATS: {
      when: (_ctx, ev, { peers, refuse }) => {
        const roster = peers.RosterMachine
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
        helpers.peers.RosterMachine.attendees.some((a) => a.id === ev.id),
      emit: 'REMOVED',
    },
  },

  selectors: {},
})

/** The roster's side of the relationship, wired from here — this file
 *  already imports roster.ts for `peers:`, and the reverse import would be a
 *  module cycle (see the note in roster.ts). */
RosterMachine.subscribes.push(
  { from: DeskMachine, event: 'REGISTERED', dispatch: 'RECORD' },
  { from: DeskMachine, event: 'SEATS_CHANGED', dispatch: 'RESIZE' },
  { from: DeskMachine, event: 'REMOVED', dispatch: 'DROP' },
  { from: DeskMachine, event: 'UPDATED', dispatch: 'AMEND' },
)

export default DeskMachine

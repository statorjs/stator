import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import type { Registration, Ticket } from '../lib/schemas.ts'

export type Attendee = {
  id: string
  name: string
  email: string
  seats: number
  ticket: Ticket
  /** Marketing opt-in — optional, carried through the typed commit path. */
  updates: boolean
}

type RosterContext = { attendees: Attendee[]; capacity: number }

/** The whole event's seat budget. */
export const CAPACITY = 24

function genId(): string {
  return Math.random().toString(36).slice(2, 10)
}

function seatsTaken(attendees: Attendee[]): number {
  return attendees.reduce((sum, a) => sum + a.seats, 0)
}

/**
 * The roster — one shared instance for every session, live on every open
 * desk. Sessions can't dispatch here directly: registrations arrive through
 * the desk's emits, already checked against the desk's schemas, so every
 * event here is `serverOnly` and typed without a validator. The truth rules
 * run AGAIN on arrival — two desks can both pass their guards in the same
 * instant, and the roster is where that race resolves.
 */
export default defineMachine({
  name: 'RosterMachine',
  lifecycle: 'shared',
  // The roster is shown to everyone at the desk.
  access: () => true,
  persist: true,
  events: events({
    RECORD: serverOnly<Registration>(),
    AMEND: serverOnly<Registration & { id: string }>(),
    RESIZE: serverOnly<{ id: string; seats: number }>(),
    DROP: serverOnly<{ id: string }>(),
  }),

  // The desk→roster subscriptions live in desk.ts: declaring them here would
  // import desk.ts while desk.ts imports this file for `peers:`, a module
  // cycle. The importing end owns both halves of the relationship (the app
  // machines guide, "Mutual machine relationships").

  context: { attendees: [], capacity: CAPACITY } as RosterContext,
  initial: 'open',
  states: {
    open: {
      on: {
        RECORD: (ctx, { name, email, seats, ticket, updates }) => {
          if (ctx.attendees.some((a) => a.email === email)) return
          if (seatsTaken(ctx.attendees) + seats > ctx.capacity) return
          ctx.attendees.push({ id: genId(), name, email, seats, ticket, updates })
        },
        AMEND: (ctx, { id, name, email, seats, ticket, updates }) => {
          const attendee = ctx.attendees.find((a) => a.id === id)
          if (!attendee) return
          if (ctx.attendees.some((a) => a.id !== id && a.email === email)) return
          if (seatsTaken(ctx.attendees) - attendee.seats + seats > ctx.capacity) return
          // Replace fields in place — the row keeps its id and position, so
          // the keyed list patches the row instead of reordering it.
          Object.assign(attendee, { name, email, seats, ticket, updates })
        },
        RESIZE: (ctx, ev) => {
          const attendee = ctx.attendees.find((a) => a.id === ev.id)
          if (!attendee) return
          if (seatsTaken(ctx.attendees) - attendee.seats + ev.seats > ctx.capacity) return
          attendee.seats = ev.seats
        },
        DROP: (ctx, ev) => {
          const at = ctx.attendees.findIndex((a) => a.id === ev.id)
          if (at !== -1) ctx.attendees.splice(at, 1)
        },
      },
    },
  },

  selectors: {
    attendees: (ctx) => ctx.attendees,
    count: (ctx) => ctx.attendees.length,
    seatsTaken: (ctx) => seatsTaken(ctx.attendees),
    seatsLeft: (ctx) => ctx.capacity - seatsTaken(ctx.attendees),
    capacity: (ctx) => ctx.capacity,
    isFull: (ctx) => seatsTaken(ctx.attendees) >= ctx.capacity,
  },
})

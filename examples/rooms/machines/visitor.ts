import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'

/** What a room holds about this visitor. */
export type Seat = { name: string | null; vote: string | null; host: boolean }
type VisitorContext = { seats: Record<string, Seat> }

/**
 * What this visitor's own page needs to know about them in each room: the
 * name they gave, how they voted and whether the room is theirs to end. A
 * page has no way to ask a room "which of these is me", so the room's answer
 * is copied here, where only this visitor's browser reads it. A browser
 * sends this machine nothing, and it decides nothing.
 */
export default defineMachine({
  name: 'Visitor',
  lifecycle: 'session',
  events: events({
    // Sent by a flow: what the room holds about this visitor.
    SEATED: serverOnly<{ room: string } & Seat>(),
  }),
  context: { seats: {} } as VisitorContext,
  initial: 'ready',
  states: {
    ready: {
      on: {
        SEATED: (ctx, ev) => {
          ctx.seats[ev.room] = { name: ev.name, vote: ev.vote, host: ev.host }
        },
      },
    },
  },
  selectors: {
    seat: (ctx) => (room: string): Seat => ctx.seats[room] ?? { name: null, vote: null, host: false },
  },
})

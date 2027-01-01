import { defineMachine, events, type SessionRef, serverOnly } from '@statorjs/stator/machine'

// Both are sent by the flows that hear a page open and close
// (`flows/floor.ts`). No browser may say that somebody arrived or left.
const FloorEvents = events({
  ARRIVED: serverOnly<{ session: SessionRef }>(),
  LEFT: serverOnly<{ session: SessionRef }>(),
})

/**
 * Who is in the shop right now: every visitor with a live page open.
 *
 * A visitor is counted once however many pages they have open, so the count
 * is kept by session, with how many of that session's pages are open. The
 * session is named by a reference the framework supplies, which is not its
 * id and is never shown to a page.
 *
 * Held in memory and never saved. It is true of this process and this
 * minute: a restart empties it, and it refills as open pages reconnect.
 */
export default defineMachine({
  name: 'FloorMachine',
  lifecycle: 'shared',
  // The count is on every page, for every visitor.
  access: () => true,
  events: FloorEvents,
  context: { here: {} as Record<string, number> },
  initial: 'open',
  states: {
    open: {
      on: {
        ARRIVED: (ctx, ev) => {
          ctx.here[ev.session] = (ctx.here[ev.session] ?? 0) + 1
        },
        LEFT: (ctx, ev) => {
          const pages = (ctx.here[ev.session] ?? 0) - 1
          if (pages > 0) ctx.here[ev.session] = pages
          else delete ctx.here[ev.session]
        },
      },
    },
  },
  selectors: {
    count: (ctx) => Object.keys(ctx.here).length,
  },
})

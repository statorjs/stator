import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import type { StaffClaims } from './staff.ts'

type Did = 'created' | 'updated' | 'deleted'

/** The last write this session made, for the list page to say so. */
export type Saved = { did: Did; id: number; name: string }

const NOT_ALLOWED = 'Your account can view customers but not change them.'

/**
 * The two things about a write that belong to the session and not to the
 * database: whether this person may make one, and what the last one was.
 *
 * A route that writes a customer asks first, with `CHANGE`. The guard answers
 * from the session's claims, which hold the person's role, and a refusal goes
 * back to the form as it stands. The route then awaits the database itself,
 * so anything only the database can find, such as an email that is already
 * taken, is in the same answer. When the write has worked the route records
 * it with `WROTE`.
 *
 * Both events are `serverOnly`: a browser can neither ask on a route's behalf
 * nor claim a write happened. The machine keeps no rows. Customers stay in
 * the database and each page reads the ones it shows.
 */
export default defineMachine({
  name: 'EditorMachine',
  lifecycle: 'session',
  events: events({
    CHANGE: serverOnly<Record<never, never>>(),
    WROTE: serverOnly<Saved>(),
    /** The list page has shown the last write and is done with it. */
    CLEAR: null,
  }),
  refusals: {} as 'forbidden',
  context: { saved: null as Saved | null },
  initial: 'ready',
  states: {
    ready: {
      on: {
        CHANGE: {
          when: (_ctx, _ev, { claims, refuse }) =>
            claims<StaffClaims>()?.role === 'admin' ||
            refuse('forbidden', { message: NOT_ALLOWED }),
        },
        WROTE: (ctx, { did, id, name }) => {
          ctx.saved = { did, id, name }
        },
        CLEAR: (ctx) => {
          ctx.saved = null
        },
      },
    },
  },
  selectors: {
    /** What the list page says about the last write, if there is one. */
    saved: (ctx) => ctx.saved,
  },
})

import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

/**
 * The gateway machine: inventory takes no event from a browser, so it is
 * commanded THROUGH this session machine, whose guard is the authorization
 * boundary. The shared-machines guide has the pattern. The demo's "become admin" is a dev-mode
 * toggle, honestly labeled; a real app gates BECOME_ADMIN with auth.
 */
export default defineMachine({
  name: 'AdminMachine',
  lifecycle: 'session',
  events: events({
    BECOME_ADMIN: browserAllowed(),
    LEAVE_ADMIN: browserAllowed(),
    REQUEST_RESTOCK: browserAllowed(v.object({ sku: v.string() })),
  }),
  emits: {
    restockRequested: {
      payload: (_ctx, ev: { sku: string }) => ({ sku: ev.sku }),
    },
  },
  context: { isAdmin: false },
  initial: 'ready',
  states: {
    ready: {
      on: {
        BECOME_ADMIN: {
          do: (ctx) => {
            ctx.isAdmin = true
          },
        },
        LEAVE_ADMIN: {
          do: (ctx) => {
            ctx.isAdmin = false
          },
        },
        REQUEST_RESTOCK: {
          // The gate. A forged POST without the toggle is silently dropped
          // (committed: false on the wire).
          when: (ctx) => ctx.isAdmin,
          emit: 'restockRequested',
        },
      },
    },
  },
  selectors: {
    isAdmin: (ctx) => ctx.isAdmin,
  },
})

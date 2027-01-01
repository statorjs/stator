import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
import { cleanSignature } from '../lib/rules.ts'

type VisitorContext = {
  /** How many times this session has signed — powers the "thanks" note. */
  signedCount: number
}

/** Per-visitor state. Client events land here first, and a flow carries
 *  the SIGNED announcement to the shared book. */
export default defineMachine({
  name: 'VisitorMachine',
  lifecycle: 'session',
  // The schema says what a signature is made of; `cleanSignature` says
  // whether it is worth keeping.
  events: events({ SIGN: browserAllowed(v.object({ name: v.string(), message: v.string() })) }),

  emits: {
    SIGNED: {
      payload: (_ctx: VisitorContext, ev: { name: string; message: string }) => ({
        name: ev.name,
        message: ev.message,
      }),
    },
  },

  context: { signedCount: 0 } as VisitorContext,
  initial: 'idle',
  states: {
    idle: {
      on: {
        SIGN: {
          do: (ctx, ev) => {
            if (cleanSignature(ev.name, ev.message)) ctx.signedCount += 1
          },
          emit: 'SIGNED',
        },
      },
    },
  },

  selectors: {
    signedCount: (ctx) => ctx.signedCount,
    hasSigned: (ctx) => ctx.signedCount > 0,
  },
})

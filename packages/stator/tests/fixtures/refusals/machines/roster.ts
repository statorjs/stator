import { defineMachine, events, serverOnly } from '../../../../src/server/define-machine.ts'

/** A shared machine that refuses, with a reason, every registration the desk
 *  delivers. The desk's caller must never see that reason. */
export default defineMachine({
  name: 'RosterMachine',
  lifecycle: 'shared',
  events: events({ NOTE: serverOnly() }),
  context: { noted: 0 },
  initial: 'ready',
  states: {
    ready: {
      on: {
        NOTE: {
          when: (_ctx, _ev, { refuse }) => refuse('roster-full', { message: 'private detail' }),
          do: (ctx) => {
            ctx.noted += 1
          },
        },
      },
    },
  },
  selectors: { noted: (ctx) => ctx.noted },
})

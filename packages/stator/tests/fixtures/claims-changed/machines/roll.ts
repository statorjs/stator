import { defineMachine, events, serverOnly } from '../../../../src/engine/index.ts'

/** Who the server has heard sign in or out, in the order it heard. */
export default defineMachine({
  name: 'RollMachine',
  lifecycle: 'shared',
  events: events({ SEEN: serverOnly<{ user: string | null }>() }),
  context: { seen: [] as Array<string | null> },
  initial: 'open',
  states: {
    open: {
      on: {
        SEEN: (ctx, ev) => {
          ctx.seen.push(ev.user)
        },
      },
    },
  },
  selectors: {},
})

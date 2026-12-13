import { defineMachine } from '../../../../src/server/define-machine.ts'

/** Events as a type only: nothing is validated, as in 3.1. */
export default defineMachine({
  name: 'PlainDesk',
  lifecycle: 'session',
  events: {} as { type: 'NOTE'; text: string },
  context: { log: [] as string[] },
  initial: 'open',
  states: {
    open: {
      on: {
        NOTE: (ctx, ev) => {
          ctx.log.push(`NOTE ${Object.keys(ev).sort().join(',')} ${typeof ev.text}`)
        },
      },
    },
  },
  selectors: { log: (ctx) => ctx.log.join(' | ') || 'empty' },
})

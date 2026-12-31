import { browser, defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

/** A webhook inbox: a delivery id seen before is refused as a duplicate. */
export default defineMachine({
  name: 'InboxMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ DELIVER: browser(payload<{ id: string }>()), IGNORE: browser() }),
  emits: { delivered: null },
  context: { seen: [] as string[] },
  initial: 'ready',
  states: {
    ready: {
      on: {
        DELIVER: {
          when: (ctx, ev, { refuse }) =>
            !ctx.seen.includes(ev.id) || refuse('duplicate', { message: 'Seen before.' }),
          do: (ctx, ev) => {
            ctx.seen.push(ev.id)
          },
          emit: 'delivered',
        },
        IGNORE: { when: () => false },
      },
    },
  },
  selectors: { seen: (ctx) => ctx.seen },
})

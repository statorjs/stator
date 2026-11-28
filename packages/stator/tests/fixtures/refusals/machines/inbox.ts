import { defineMachine } from '../../../../src/server/define-machine.ts'

/** A webhook inbox: a delivery id seen before is refused as a duplicate. */
export default defineMachine({
  name: 'InboxMachine',
  lifecycle: 'app',
  events: {} as { type: 'DELIVER'; id: string } | { type: 'IGNORE' },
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

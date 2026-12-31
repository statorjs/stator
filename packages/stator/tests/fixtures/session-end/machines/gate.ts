import { defineMachine, events, serverOnly } from '../../../../src/server/define-machine.ts'

/** Says whose sessions are to end. What ends them is a flow that hears it. */
export default defineMachine({
  name: 'GateMachine',
  lifecycle: 'shared',
  events: events({ CUT: serverOnly<{ userId: string }>() }),
  emits: { cut: { payload: (_ctx, ev: { userId: string }) => ({ userId: ev.userId }) } },
  context: {},
  initial: 'open',
  states: { open: { on: { CUT: { emit: 'cut' } } } },
  selectors: {},
})

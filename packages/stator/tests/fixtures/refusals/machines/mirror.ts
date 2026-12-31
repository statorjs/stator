import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

/** Refuses, with a reason, every delivery the inbox emits. */
export default defineMachine({
  name: 'MirrorMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ COPY: browserAllowed() }),
  context: {},
  initial: 'ready',
  states: {
    ready: { on: { COPY: { when: (_ctx, _ev, { refuse }) => refuse('mirror-off') } } },
  },
})

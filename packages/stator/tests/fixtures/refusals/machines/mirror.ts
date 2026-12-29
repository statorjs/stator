import { defineMachine, events } from '../../../../src/server/define-machine.ts'
import Inbox from './inbox.ts'

/** Refuses, with a reason, every delivery the inbox emits. */
export default defineMachine({
  name: 'MirrorMachine',
  lifecycle: 'shared',
  access: () => true,
  subscribes: [{ from: Inbox, event: 'delivered', dispatch: 'COPY' }],
  events: events({ COPY: null }),
  context: {},
  initial: 'ready',
  states: {
    ready: { on: { COPY: { when: (_ctx, _ev, { refuse }) => refuse('mirror-off') } } },
  },
})

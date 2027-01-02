import {
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../../../../src/server/define-machine.ts'

/** SAVE waits on the database in `saving`. TOUCH only writes after. */
export default defineMachine({
  name: 'Editor',
  lifecycle: 'session',
  events: events({ SAVE: browserAllowed(), TOUCH: browserAllowed(), SAVED: serverOnly() }),
  context: {},
  initial: 'ready',
  on: { TOUCH: { effect: async () => null } },
  states: {
    ready: { on: { SAVE: { to: 'saving' } } },
    saving: {
      entry: async (): Promise<{ type: 'SAVED' }> => ({ type: 'SAVED' }),
      on: { SAVED: { to: 'ready' } },
    },
  },
})

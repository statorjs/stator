import { defineMachine } from '@statorjs/stator/machine'

export default defineMachine({
  name: 'PresenceBoard',
  lifecycle: 'app',
  context: { total: 0 },
  initial: 'ready',
  states: { ready: {} },
  selectors: { total: (ctx) => ctx.total },
})

import { browserAllowed, defineMachine, events } from '../../../../src/server/define-machine.ts'

export interface Claims {
  role: string
}

/** Staff reach it, and nobody else. */
export default defineMachine({
  name: 'StaffMachine',
  lifecycle: 'shared',
  access: (claims: Claims | undefined) => claims?.role === 'staff',
  events: events({ ADD: browserAllowed() }),
  context: { notes: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        ADD: (ctx) => {
          ctx.notes += 1
        },
      },
    },
  },
  selectors: { notes: (ctx) => ctx.notes },
})

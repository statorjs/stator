import { defineMachine, events } from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'
import Gate from './gate.ts'

type Staff = { role: 'admin' | 'viewer' }
type Ctx = { name: string; swept: number }

// A shared machine: one instance, with no session of its own.
export default defineMachine({
  name: 'HallMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({
    RENAME: payload<{ name: string }>(),
    BY_CLAIMS: payload<{ name: string }>(),
    SWEEP: null,
  }),
  subscribes: [{ from: Gate, event: 'asked', dispatch: 'RENAME' }],
  emits: { renamed: { payload: (ctx: Ctx) => ({ name: ctx.name }) } },
  context: { name: 'hall', swept: 0 } as Ctx,
  initial: 'open',
  states: {
    open: {
      after: [{ delay: 30, send: { type: 'SWEEP' } }],
      on: {
        // The system may, and so may an admin.
        RENAME: {
          when: (_ctx, _ev, { sender }) => {
            const who = sender<Staff>()
            return who.system || who.claims?.role === 'admin'
          },
          do: (ctx, ev) => {
            ctx.name = ev.name
          },
          emit: 'renamed',
        },
        // `claims()` is the machine's session's claims, and this machine has
        // no session.
        BY_CLAIMS: {
          when: (_ctx, _ev, { claims }) => claims<Staff>()?.role === 'admin',
          do: (ctx, ev) => {
            ctx.name = ev.name
          },
        },
        // The machine's own timer.
        SWEEP: {
          when: (_ctx, _ev, { sender }) => sender().system,
          do: (ctx) => {
            ctx.swept += 1
          },
        },
      },
    },
  },
  selectors: { name: (ctx) => ctx.name, swept: (ctx) => ctx.swept },
})

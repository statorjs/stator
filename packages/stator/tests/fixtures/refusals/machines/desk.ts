import {
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

/** A desk whose guard says why it refuses. `dup@x` is refused with a reason,
 *  `quiet@x` is refused without one, anything else registers. `PROBE` is
 *  refused with a reason but no page offers it; `AUDIT_OK` is refused with a
 *  reason but is server-only. Both must be turned away before the guard. */
export default defineMachine({
  name: 'DeskMachine',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(payload<{ email: string }>()),
    PROBE: browserAllowed(),
    AUDIT_OK: serverOnly(),
    CLOSE: browserAllowed(),
    BOOM: browserAllowed(),
  }),
  emits: { registered: null },
  context: { count: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: {
          when: (_ctx, ev, { refuse }) => {
            if (ev.email === 'dup@x') {
              return refuse('duplicate', {
                issues: [{ path: ['email'], message: 'That email is already on the roster.' }],
              })
            }
            return ev.email !== 'quiet@x'
          },
          do: (ctx) => {
            ctx.count += 1
          },
          emit: 'registered',
        },
        PROBE: { when: (_ctx, _ev, { refuse }) => refuse('probe') },
        AUDIT_OK: { when: (_ctx, _ev, { refuse }) => refuse('forged') },
        CLOSE: { to: 'closed' },
        BOOM: {
          when: () => {
            throw new Error('guard bug')
          },
        },
      },
    },
    closed: {},
  },
  selectors: { count: (ctx) => ctx.count },
})

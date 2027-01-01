// Type-level tests for `machine.submit(type, fixed?, options?)`: the event
// name comes from the machine's own events, and the fixed fields are a
// partial of that event's payload as a sender writes it. Checked by
// `tsc --noEmit`.
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import type { InstanceOf } from '../src/template/types.ts'

declare function schema<Out extends object, In = Out>(): StandardSchemaV1<In, Out>

const Desk = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(schema<{ name: string; seats: number }>()),
    // A transform: the sender writes a string, the handler gets a Date.
    SCHEDULE: browserAllowed(schema<{ at: Date }, { at: string }>()),
    CLOSE: browserAllowed(),
  }),
  context: {},
  initial: 'open',
  states: { open: { on: { REGISTER: {}, SCHEDULE: {}, CLOSE: {} } } },
})

const Board = defineMachine({
  name: 'Board',
  lifecycle: 'shared',
  events: events({ POST: serverOnly(schema<{ text: string }>()) }),
  context: {},
  initial: 'open',
  states: { open: { on: { POST: {} } } },
})

declare const desk: InstanceOf<typeof Desk>
declare const board: InstanceOf<typeof Board>

desk.submit('REGISTER')
desk.submit('REGISTER', { seats: 2 })
// A form is reset once its event commits, and may ask not to be.
desk.submit('REGISTER', {}, { reset: false })
// @ts-expect-error the options are the ones submit knows
desk.submit('REGISTER', {}, { clear: true })
desk.submit('CLOSE')
// The fixed fields are the sender's side of a transform.
desk.submit('SCHEDULE', { at: '2026-01-01' })

// @ts-expect-error — not an event of Desk
desk.submit('REGISTR')
// @ts-expect-error — not a field of REGISTER
desk.submit('REGISTER', { id: 'x' })
// @ts-expect-error — `seats` is a number
desk.submit('REGISTER', { seats: '2' })
// @ts-expect-error — the handler's type, not the sender's
desk.submit('SCHEDULE', { at: new Date() })
// @ts-expect-error — the type is the first argument
desk.submit('REGISTER', { type: 'CLOSE' })
// @ts-expect-error — a shared machine with no access rule takes no events from the browser
board.submit('POST')

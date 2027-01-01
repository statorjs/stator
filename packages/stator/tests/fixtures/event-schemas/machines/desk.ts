import { browserAllowed, events, serverOnly } from '../../../../src/engine/index.ts'
import { defineMachine } from '../../../../src/server/define-machine.ts'
import { alwaysFails, isoDate, notAnObject, number, object, string } from '../lib/schema.ts'

const DeskEvents = events({
  REGISTER: browserAllowed(
    object<{ name: string; seats: number }>({ name: string, seats: number }),
  ),
  SCHEDULE: browserAllowed(object<{ at: Date }, { at: string }>({ at: isoDate })),
  LOOKUP: browserAllowed(object<{ id: string }>({ id: string }, { async: true })),
  CLOSE: browserAllowed(),
  FLOOD: browserAllowed(alwaysFails(40)),
  BROKEN: browserAllowed(notAnObject),
  SETTLED: serverOnly<{ receipt: string }>(),
})

/** Records what its handlers were handed, so a test reads the event as the
 *  machine saw it. */
const Desk = defineMachine({
  name: 'SchemaDesk',
  lifecycle: 'session',
  events: DeskEvents,
  context: { log: [] as string[] },
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: (ctx, ev) => {
          ctx.log.push(`REGISTER ${Object.keys(ev).sort().join(',')} ${ev.name} ${ev.seats}`)
        },
        SCHEDULE: (ctx, ev) => {
          ctx.log.push(`SCHEDULE ${ev.at instanceof Date ? ev.at.toISOString() : typeof ev.at}`)
        },
        LOOKUP: (ctx, ev) => {
          ctx.log.push(`LOOKUP ${ev.id}`)
        },
        CLOSE: (ctx, ev) => {
          ctx.log.push(`CLOSE ${Object.keys(ev).sort().join(',')}`)
        },
        FLOOD: () => {},
        BROKEN: () => {},
        SETTLED: () => {},
      },
    },
  },
  selectors: { log: (ctx) => ctx.log.join(' | ') || 'empty' },
})

export default Desk

import { browserAllowed, events, serverOnly } from '../../../../src/engine/index.ts'
import { defineMachine } from '../../../../src/server/define-machine.ts'
import { isoDate, object, string } from '../lib/schema.ts'

const LedgerEvents = events({
  // A webhook's body: server-only, and checked where server code sends it.
  PAYMENT: serverOnly(
    object<{ id: string; at: Date }, { id: string; at: string }>({ id: string, at: isoDate }),
  ),
  // Raised from data the server already trusts: typed, never checked.
  NOTED: serverOnly<{ note: unknown }>(),
  LOAD: browserAllowed(),
  // An effect's completion. Its schema takes a string and gives a Date, so
  // running it again on the Date the effect returns would refuse it.
  LOADED: serverOnly(object<{ at: Date }, { at: string }>({ at: isoDate })),
  TICKED: serverOnly(object<{ at: Date }, { at: string }>({ at: isoDate })),
})
type LedgerEvent = typeof LedgerEvents

export default defineMachine({
  name: 'SchemaLedger',
  lifecycle: 'shared',
  access: () => true,
  events: LedgerEvents,
  context: { log: [] as string[] },
  initial: 'ready',
  states: {
    ready: {
      on: {
        PAYMENT: (ctx, ev) => {
          ctx.log.push(`PAYMENT ${ev.id} ${ev.at instanceof Date}`)
        },
        NOTED: (ctx, ev) => {
          ctx.log.push(`NOTED ${typeof ev.note}`)
        },
        LOAD: {
          to: 'waiting',
          effect: async (): Promise<LedgerEvent | null> => ({ type: 'LOADED', at: new Date(0) }),
        },
        LOADED: (ctx, ev) => {
          ctx.log.push(`LOADED ${ev.at instanceof Date}`)
        },
        TICKED: (ctx, ev) => {
          ctx.log.push(`TICKED ${ev.at instanceof Date}`)
        },
      },
    },
    waiting: {
      after: [{ delay: 5, send: { type: 'TICKED', at: new Date(0) } }],
      on: {
        LOADED: (ctx, ev) => {
          ctx.log.push(`LOADED ${ev.at instanceof Date}`)
        },
        TICKED: {
          to: 'ready',
          do: (ctx, ev) => {
            ctx.log.push(`TICKED ${ev.at instanceof Date}`)
          },
        },
      },
    },
  },
  selectors: { log: (ctx) => ctx.log },
})

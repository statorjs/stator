import type { Sender } from '../../../../src/engine/index.ts'
import {
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../../../../src/server/define-machine.ts'
import { payload } from '../../../helpers/payload.ts'

type Staff = { role: 'admin' | 'viewer' }
type Events =
  | { type: 'ASK'; name: string }
  | { type: 'TOUCH' }
  | { type: 'FETCH' }
  | { type: 'FETCHED' }
type Ctx = { touchedBy: string; fetchedBy: string }

const labels = ['system', 'admin', 'viewer', 'nobody'] as const
const who = (sender: Sender<Staff>): string =>
  sender.system ? 'system' : (sender.claims?.role ?? 'nobody')

// A session machine. It passes ASK on to the hall, and records who sent
// TOUCH and who sent an effect's completion: one guarded transition for each
// sender there can be.
export default defineMachine({
  name: 'GateMachine',
  lifecycle: 'session',
  events: events({
    ASK: browserAllowed(payload<{ name: string }>()),
    TOUCH: browserAllowed(),
    FETCH: browserAllowed(),
    FETCHED: serverOnly(),
  }),
  emits: { asked: { payload: (_ctx: Ctx, ev: { name: string }) => ({ name: ev.name }) } },
  context: { touchedBy: '', fetchedBy: '' } as Ctx,
  initial: 'open',
  states: {
    open: {
      on: {
        ASK: { emit: 'asked' },
        TOUCH: labels.map((label) => ({
          when: (_ctx: Ctx, _ev: unknown, { sender }: { sender: <T>() => Sender<T> }) =>
            who(sender<Staff>()) === label,
          do: (ctx: Ctx) => {
            ctx.touchedBy = label
          },
        })),
        FETCH: { effect: async (): Promise<Events> => ({ type: 'FETCHED' }) },
        FETCHED: labels.map((label) => ({
          when: (_ctx: Ctx, _ev: unknown, { sender }: { sender: <T>() => Sender<T> }) =>
            who(sender<Staff>()) === label,
          do: (ctx: Ctx) => {
            ctx.fetchedBy = label
          },
        })),
      },
    },
  },
  selectors: { touchedBy: (ctx) => ctx.touchedBy, fetchedBy: (ctx) => ctx.fetchedBy },
})

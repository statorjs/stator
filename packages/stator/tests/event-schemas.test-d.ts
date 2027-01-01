// Type-level tests for event payload schemas: the union `events()` infers
// from a map, what handlers see (the schema's output) against what a sender
// outside the machine writes (its input), and that a machine declared with
// `{} as Union` is typed as before. Checked by `tsc --noEmit`.
import { dispatch, machine } from '../src/client/index.ts'
import {
  type AnyMachineDef,
  type BrowserEventOf,
  browserAllowed,
  createActor,
  defineMachine,
  type EventInputOf,
  type EventOf,
  events,
  type MachineDef,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import type { InstanceOf } from '../src/template/types.ts'

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
function expectType<T>(_v: T): void {}
declare function is<A, B>(..._: Equal<A, B> extends true ? [] : ['not equal', A, B]): void

// A hand-written Standard Schema: all a door or a type ever reads.
declare function schema<Out extends object, In = Out>(): StandardSchemaV1<In, Out>

const DeskEvents = events({
  REGISTER: browserAllowed(schema<{ name: string; seats: number }>()),
  // A transform: the sender writes a string, the handler gets a Date.
  SCHEDULE: browserAllowed(schema<{ at: Date }, { at: string }>()),
  // A default: optional going in, present coming out.
  INVITE: browserAllowed(
    schema<{ email: string; note: string }, { email: string; note?: string }>(),
  ),
  REMOVE: browserAllowed(schema<{ id: string }>()),
  CLOSE: serverOnly(),
  CHARGE_OK: serverOnly<{ receipt: string }>(),
  WEBHOOK: serverOnly(schema<{ paid: boolean }, { status: string }>()),
})
type DeskEvent = typeof DeskEvents

const Desk = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: DeskEvents,
  context: { names: [] as string[], at: null as Date | null, receipt: '' },
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: {
          when: (_ctx, ev) => ev.seats > 0 && ev.name.length > 1,
          do: (ctx, ev) => {
            ctx.names.push(ev.name)
            // @ts-expect-error — not a field of REGISTER
            ev.id
          },
          // The completion is typed against the whole union, by annotation.
          effect: async (_ctx, ev): Promise<DeskEvent | null> => ({
            type: 'CHARGE_OK',
            receipt: ev.name,
          }),
        },
        SCHEDULE: (ctx, ev) => {
          expectType<Date>(ev.at)
          ctx.at = ev.at
        },
        INVITE: (_ctx, ev) => {
          expectType<string>(ev.note)
        },
        REMOVE: [{ when: (_ctx, ev) => ev.id !== '', do: () => {} }],
        CLOSE: { to: 'closed' },
        CHARGE_OK: (ctx, ev) => {
          ctx.receipt = ev.receipt
        },
        WEBHOOK: (_ctx, ev) => {
          expectType<boolean>(ev.paid)
        },
      },
    },
    closed: {
      after: [{ delay: 10, send: { type: 'CLOSE' } }],
      entry: async (): Promise<DeskEvent | null> => ({ type: 'CHARGE_OK', receipt: 'r' }),
    },
  },
  selectors: { count: (ctx) => ctx.names.length },
})

// --- the union ------------------------------------------------------------

is<EventOf<typeof Desk>, DeskEvent>()
is<
  EventOf<typeof Desk>['type'],
  'REGISTER' | 'SCHEDULE' | 'INVITE' | 'REMOVE' | 'CLOSE' | 'CHARGE_OK' | 'WEBHOOK'
>()

// Members are what the hand-written union would be, to anything that reads
// string keys.
type Plain<E> = E extends unknown ? { [K in keyof E as K extends string ? K : never]: E[K] } : never
is<
  Plain<DeskEvent>,
  | { type: 'REGISTER'; name: string; seats: number }
  | { type: 'SCHEDULE'; at: Date }
  | { type: 'INVITE'; email: string; note: string }
  | { type: 'REMOVE'; id: string }
  | { type: 'CLOSE' }
  | { type: 'CHARGE_OK'; receipt: string }
  | { type: 'WEBHOOK'; paid: boolean }
>()

// An output, as an effect or the engine holds it, is a member.
const out: DeskEvent = { type: 'SCHEDULE', at: new Date() }
// @ts-expect-error — the input of SCHEDULE is not its output
const wrongOut: DeskEvent = { type: 'SCHEDULE', at: '2026-01-01' }
// @ts-expect-error — an undeclared key
const extra: DeskEvent = { type: 'REMOVE', id: 'a', more: 1 }
void [out, wrongOut, extra]

// The engine's own send takes outputs: it never validates.
const actor = createActor(Desk)
actor.send({ type: 'SCHEDULE', at: new Date() })
actor.send({ type: 'CLOSE' })
// @ts-expect-error — a string is the input, and the engine takes the output
actor.send({ type: 'SCHEDULE', at: 'tomorrow' })

// --- the input ------------------------------------------------------------

is<
  EventInputOf<typeof Desk>,
  | { type: 'REGISTER'; name: string; seats: number }
  | { type: 'SCHEDULE'; at: string }
  | { type: 'INVITE'; email: string; note?: string }
  | { type: 'REMOVE'; id: string }
  | { type: 'CLOSE' }
  | { type: 'CHARGE_OK'; receipt: string }
  | { type: 'WEBHOOK'; status: string }
>()
is<BrowserEventOf<typeof Desk>, EventInputOf<typeof Desk>>()

// Island dispatch and template send are typed by the input.
void dispatch(Desk, { type: 'SCHEDULE', at: '2026-01-01' })
void dispatch(Desk, { type: 'INVITE', email: 'a@b.c' })
void dispatch(Desk, { type: 'CLOSE' })
// @ts-expect-error — a Date is the output; the wire carries the input
void dispatch(Desk, { type: 'SCHEDULE', at: new Date() })
// @ts-expect-error — a missing field
void dispatch(Desk, { type: 'REGISTER', name: 'a' })
// @ts-expect-error — an undeclared key
void dispatch(Desk, { type: 'REMOVE', id: 'a', more: 1 })
// @ts-expect-error — an undeclared event
void dispatch(Desk, { type: 'NOPE' })

declare const desk: InstanceOf<typeof Desk>
desk.send({ type: 'SCHEDULE', at: '2026-01-01' })
// @ts-expect-error — the output, where the input is wanted
desk.send({ type: 'SCHEDULE', at: new Date() })
expectType<number>(desk.count)
expectType<'open' | 'closed'>(desk.state)

// An event whose input and output agree passes from one to the other.
declare const removeOut: Extract<DeskEvent, { type: 'REMOVE' }>
void dispatch(Desk, removeOut)

// --- a def is still a def ---------------------------------------------------

const anyDef: AnyMachineDef = Desk
const defs: MachineDef[] = [Desk]
void [anyDef, defs]
defineMachine({
  name: 'Reader',
  lifecycle: 'session',
  peers: [Desk],
  context: {},
  initial: 'a',
  states: { a: {} },
  selectors: { doubled: (_ctx, h) => h.peers.Desk.count * 2 },
})
// An existential def's events stay loose.
is<EventInputOf<AnyMachineDef>, EventOf<AnyMachineDef>>()

// --- inline in defineMachine ------------------------------------------------

const Inline = defineMachine({
  name: 'Inline',
  lifecycle: 'session',
  events: events({ INC: browserAllowed(), ADD: browserAllowed(schema<{ by: number }>()) }),
  context: { n: 0 },
  initial: 'a',
  states: {
    a: {
      on: {
        INC: (ctx) => void ctx.n++,
        ADD: (ctx, ev) => {
          ctx.n += ev.by
        },
        // @ts-expect-error — not a declared event
        SUB: () => {},
      },
    },
  },
})
is<EventInputOf<typeof Inline>, { type: 'INC' } | { type: 'ADD'; by: number }>()

// A shared machine with no access rule takes nothing from the browser, map
// or not.
const Closed = defineMachine({
  name: 'Closed',
  lifecycle: 'shared',
  events: events({ TICK: serverOnly() }),
  context: {},
  initial: 'a',
  states: { a: { on: { TICK: () => {} } } },
})
// @ts-expect-error — no access rule, so no browser reaches it
void dispatch(Closed, { type: 'TICK' })
is<EventInputOf<typeof Closed>, { type: 'TICK' }>()

// With a rule, a browser sends it the events of its map.
const Open = defineMachine({
  name: 'Open',
  lifecycle: 'shared',
  access: (claims: { role: string } | undefined) => claims?.role === 'admin',
  events: events({ TICK: browserAllowed() }),
  context: {},
  initial: 'a',
  states: { a: { on: { TICK: () => {} } } },
})
void dispatch(Open, { type: 'TICK' })
// @ts-expect-error — not an event of Open
void dispatch(Open, { type: 'TOCK' })

// --- a client machine is typed as before ------------------------------------

const Counter = machine({ n: 0 }, { on: { INC: (ctx) => void ctx.n++ } })
is<EventInputOf<typeof Counter>, EventOf<typeof Counter>>()
type ClientEvents = { type: 'SET'; n: number }
const Declared = machine(
  { n: 0 },
  {
    events: {} as ClientEvents,
    on: {
      SET: (c, ev) => {
        c.n = ev.n
      },
    },
  },
)
is<EventInputOf<typeof Declared>, ClientEvents>()

// --- a map is told from a hand-written union ---------------------------------

type Declares<E> = [E] extends [never]
  ? false
  : E extends unknown
    ? typeof import('../src/engine/events.ts').CHECKED extends keyof E
      ? true
      : false
    : never
is<Declares<DeskEvent>, true>()
is<Declares<{ type: 'GO'; n: number } | { type: 'STOP' }>, false>()

// Type-level tests for refusal reasons. Engine half: `refuse` exists on guard
// helpers only, returns `false`, and a guard written against `ActionHelpers`
// still assigns where a `Guard` is expected. Then the typed vocabulary
// (`refusals:`): inference is unchanged with the carrier, a code outside it is
// an error in `refuse` and in a comparison on any dispatch result, and an
// omitted carrier stays `string`. Checked by `tsc --noEmit`.
import { dispatch } from '../src/client/index.ts'
import {
  type ActionHelpers,
  type Actor,
  type AnyMachineDef,
  browserAllowed,
  createActor,
  defineMachine,
  type EventOf,
  events,
  type Guard,
  type GuardHelpers,
  type MachineDef,
  type Refusal,
  type RefusalOf,
  type SendResult,
  type StateNameOf,
} from '../src/engine/index.ts'
import { defineApiRoute, dispatchShared, type StatorApp } from '../src/server/index.ts'
import { payload } from './helpers/payload.ts'

type Events = { type: 'GO'; n: number } | { type: 'STOP' }

// A guard annotated against the supertype still assigns.
const oldStyle = (_ctx: { n: number }, ev: { type: 'GO'; n: number }, _h: ActionHelpers): boolean =>
  ev.n > 0

const M = defineMachine({
  name: 'Typed',
  lifecycle: 'session',
  events: events({ GO: browserAllowed(payload<{ n: number }>()), STOP: browserAllowed() }),
  context: { n: 0 },
  initial: 'a',
  states: {
    a: {
      on: {
        GO: [
          { when: oldStyle, to: 'a' },
          { when: (_c, _e, { refuse }) => refuse('no'), to: 'a' },
        ],
        STOP: {
          // @ts-expect-error actions get ActionHelpers, which has no refuse
          do: (_c, _e, { refuse }) => refuse('x'),
        },
      },
    },
  },
})

const a: Actor<{ n: number }, Events> = createActor(M).start()
const r: SendResult = a.send({ type: 'GO', n: 1 })
const committed: boolean = r.committed
const refusal: Refusal | undefined = r.refusal
void committed
void refusal

// refuse returns the literal false.
const g: Guard<{ n: number }, { type: 'GO'; n: number }> = (_c, _e, h) => {
  const f: false = h.refuse('code', { message: 'm', issues: [{ path: ['a', 0], message: 'm' }] })
  return f
}
void g

// @ts-expect-error a code is required
const bad: Guard<object, { type: 'GO' }> = (_c, _e, h) => h.refuse()
void bad

const badIssue = (h: GuardHelpers) =>
  // @ts-expect-error issue paths are strings and numbers
  h.refuse('invalid', { issues: [{ path: [true], message: 'm' }] })
void badIssue

// A refusal carries no data field.
// @ts-expect-error unknown property
const noData: Refusal = { code: 'full', data: { left: 2 } }
void noData

// ---------------------------------------------------------------------------
// The typed vocabulary: `refusals: {} as 'a' | 'b'` on defineMachine.
// ---------------------------------------------------------------------------

type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

type DeskEvents = { type: 'REGISTER'; email: string; seats: number } | { type: 'RESET' }
type DeskCodes = 'invalid' | 'duplicate' | 'full'

// The same machine twice, with and without the carrier. Everything but the
// carrier is identical, including a `to:` that covers only one of the three
// states (the case the `NoInfer` note in define-machine.ts guards).
const Peer = defineMachine({
  name: 'Peer',
  lifecycle: 'shared',
  access: () => true,
  context: { taken: 0 },
  initial: 'open',
  states: { open: {} },
  selectors: { taken: (ctx) => ctx.taken },
})

const Plain = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(payload<{ email: string; seats: number }>()),
    RESET: browserAllowed(),
  }),
  peers: [Peer],
  context: { count: 0, last: '' },
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: {
          when: (_c, ev, { peers, refuse }) =>
            peers.Peer.taken + ev.seats > 10 ? refuse('anything-goes') : true,
          do: (ctx, ev) => {
            ctx.count += ev.seats
            ctx.last = ev.email
          },
          to: 'closed',
        },
      },
    },
    closed: {},
    archived: {},
  },
  on: { RESET: { when: (_c, _e, { refuse }) => refuse('also-free'), do: (ctx) => void ctx } },
  selectors: { count: (ctx) => ctx.count, label: (ctx) => `#${ctx.last}` },
})

const Typed = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(payload<{ email: string; seats: number }>()),
    RESET: browserAllowed(),
  }),
  refusals: {} as DeskCodes,
  peers: [Peer],
  context: { count: 0, last: '' },
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: {
          when: (_c, ev, { peers, refuse }) =>
            peers.Peer.taken + ev.seats > 10 ? refuse('full') : true,
          do: (ctx, ev) => {
            ctx.count += ev.seats
            ctx.last = ev.email
          },
          to: 'closed',
        },
      },
    },
    closed: {},
    archived: {},
  },
  on: { RESET: { when: (_c, _e, { refuse }) => refuse('invalid'), do: (ctx) => void ctx } },
  selectors: { count: (ctx) => ctx.count, label: (ctx) => `#${ctx.last}` },
})

type Parts<D> =
  D extends MachineDef<infer C, infer E, infer S, infer Sel, infer N, infer Rc>
    ? { C: C; E: E; S: S; Sel: Sel; N: N; Rc: Rc; L: D extends { lifecycle: infer L } ? L : never }
    : never
type P = Parts<typeof Plain>
type T = Parts<typeof Typed>

// Inference of context, events, state names, selectors, name and lifecycle is
// the same with and without the carrier, and is what it was before it existed.
const sameC: Equals<P['C'], T['C']> = true
const sameE: Equals<P['E'], T['E']> = true
const sameS: Equals<P['S'], T['S']> = true
const sameSel: Equals<P['Sel'], T['Sel']> = true
const sameN: Equals<P['N'], T['N']> = true
const sameL: Equals<P['L'], T['L']> = true
const exactC: Equals<T['C'], { count: number; last: string }> = true
const exactE: Equals<T['E']['type'], DeskEvents['type']> = true
const exactS: Equals<T['S'], 'open' | 'closed' | 'archived'> = true
const exactN: Equals<T['N'], 'Desk'> = true
const exactL: Equals<T['L'], 'session'> = true
const exactSel: Equals<ReturnType<T['Sel']['label']>, string> = true
void [sameC, sameE, sameS, sameSel, sameN, sameL, exactC, exactE, exactS, exactN, exactL, exactSel]

// RefusalOf reads the vocabulary back; an omitted carrier is `string`.
const typedCodes: Equals<RefusalOf<typeof Typed>, DeskCodes> = true
const plainCodes: Equals<RefusalOf<typeof Plain>, string> = true
const anyCodes: Equals<RefusalOf<AnyMachineDef>, string> = true
const peerCodes: Equals<RefusalOf<typeof Peer>, string> = true
void [typedCodes, plainCodes, anyCodes, peerCodes]

// A typed def still goes where any def goes (peers, EventOf, StateNameOf).
const asAny: AnyMachineDef = Typed
const asDefault: MachineDef<{ count: number; last: string }, DeskEvents> = Typed
const evOf: Equals<EventOf<typeof Typed>['type'], DeskEvents['type']> = true
const stOf: Equals<StateNameOf<typeof Typed>, 'open' | 'closed' | 'archived'> = true
void [asAny, asDefault, evOf, stOf]
const Downstream = defineMachine({
  name: 'Downstream',
  lifecycle: 'session',
  peers: [Typed],
  context: {},
  initial: 'idle',
  states: { idle: {} },
  selectors: { seen: (_ctx, { peers }) => peers.Desk.count },
})
void Downstream

// A typo in `refuse` is an error: in a state's guard, in a candidate array, in
// the machine-level `on`, and in the detail-carrying form.
defineMachine({
  name: 'Typos',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(payload<{ email: string; seats: number }>()),
    RESET: browserAllowed(),
  }),
  refusals: {} as DeskCodes,
  context: {},
  initial: 'open',
  states: {
    open: {
      on: {
        REGISTER: [
          // @ts-expect-error 'duplicat' is not in the vocabulary
          { when: (_c, _e, { refuse }) => refuse('duplicat') },
          {
            when: (_c, _e, { refuse }) =>
              // @ts-expect-error 'ful' is not in the vocabulary
              refuse('ful', { message: 'No seats left.' }),
          },
          { when: (_c, _e, { refuse }) => refuse('duplicate', { issues: [] }) },
          { when: oldStyleDesk },
        ],
      },
    },
  },
  on: {
    // @ts-expect-error 'nope' is not in the vocabulary
    RESET: { when: (_c, _e, { refuse }) => refuse('nope') },
  },
})

// A guard annotated against ActionHelpers or the default GuardHelpers still
// assigns into a machine with a vocabulary (it just isn't checked).
function oldStyleDesk(_c: object, _e: DeskEvents, h: GuardHelpers): boolean {
  return h.refuse('free-form')
}

// Without the carrier, any string is a code.
defineMachine({
  name: 'Untyped',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(payload<{ email: string; seats: number }>()),
    RESET: browserAllowed(),
  }),
  context: {},
  initial: 'open',
  states: {
    open: { on: { REGISTER: { when: (_c, _e, { refuse }) => refuse('whatever') } } },
  },
})

// The carrier must be a string union.
defineMachine({
  name: 'BadCarrier',
  lifecycle: 'session',
  // @ts-expect-error codes are strings
  refusals: {} as 1 | 2,
  context: {},
  initial: 'a',
  states: { a: {} },
})

// The island: dispatch<D>() result carries the vocabulary.
async function island() {
  const result = await dispatch(Typed, { type: 'REGISTER', email: 'a@b.c', seats: 1 })
  const code: DeskCodes | undefined = result.refusal?.code
  const isDup: boolean = result.refusal?.code === 'duplicate'
  // @ts-expect-error 'duplicat' is not one of the desk's codes
  const typo: boolean = result.refusal?.code === 'duplicat'
  if (result.ok && !result.committed && result.refusal) {
    const exact: Equals<typeof result.refusal.code, DeskCodes> = true
    void exact
  }
  const untyped = await dispatch(Plain, { type: 'RESET' })
  const free: Equals<NonNullable<typeof untyped.refusal>['code'], string> = true
  void [code, isDup, typo, free]
}
void island

// API-route `dispatch` and `dispatch` results are typed by the target.
defineApiRoute({
  machines: [Typed],
  handler: async (_req, { dispatch: send }) => {
    const r = await send(Typed, { type: 'RESET' })
    const code: DeskCodes | undefined = r.refusal?.code
    // @ts-expect-error 'sold-out' is not one of the desk's codes
    const typo: boolean = r.refusal?.code === 'sold-out'
    const plain = await send(Plain, { type: 'RESET' })
    const free: Equals<NonNullable<typeof plain.refusal>['code'], string> = true
    void [code, typo, free]
    return {}
  },
})

const AppDesk = defineMachine({
  name: 'AppDesk',
  lifecycle: 'shared',
  access: () => true,
  events: events({ PING: browserAllowed(payload<{ id: string }>()) }),
  refusals: {} as 'duplicate',
  context: {},
  initial: 'idle',
  states: { idle: { on: { PING: { when: (_c, _e, { refuse }) => refuse('duplicate') } } } },
})
declare const store: Parameters<typeof dispatchShared>[0]
declare const app: StatorApp
async function webhook() {
  const a = await dispatchShared(store, AppDesk, { type: 'PING', id: 'x' })
  const b = await app.dispatch(AppDesk, { type: 'PING', id: 'x' })
  // A machine with a schema can also refuse a payload as 'invalid'.
  const exactA: Equals<NonNullable<typeof a.refusal>['code'], 'duplicate' | 'invalid'> = true
  // A machine with a schema can also refuse a payload as 'invalid'.
  const exactB: Equals<NonNullable<typeof b.refusal>['code'], 'duplicate' | 'invalid'> = true
  // @ts-expect-error 'dupe' is not AppDesk's code
  const typo: boolean = b.refusal?.code === 'dupe'
  const r: SendResult = b
  void [exactA, exactB, typo, r]
}
void webhook

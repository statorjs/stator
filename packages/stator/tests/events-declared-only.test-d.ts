// Type-level tests: a machine's events come only from an `events()` map.
// Checked by `tsc --noEmit`; run via the package `typecheck` script.
import * as v from 'valibot'
import { browserAllowed, defineMachine, events, serverOnly } from '../src/engine/index.ts'

// Declared with events(): handlers are typed from the map.
const Declared = events({
  ADD: browserAllowed(v.object({ n: v.number() })),
  CLEAR: browserAllowed(),
  DONE: serverOnly<{ id: string }>(),
})
defineMachine({
  name: 'A',
  lifecycle: 'session',
  events: Declared,
  context: { n: 0 },
  initial: 'idle',
  states: {
    idle: {
      on: {
        ADD: (ctx, ev) => {
          ctx.n += ev.n
        },
        CLEAR: (ctx) => {
          ctx.n = 0
        },
        DONE: (_c, ev) => {
          void ev.id
        },
      },
    },
  },
})

// The value is still the event union, which an effect's return type names.
type AnEvent = typeof Declared
const done: AnEvent = { type: 'DONE', id: 'x' }
// @ts-expect-error not one of the declared events
const other: AnEvent = { type: 'OTHER' }
void [done, other]

// A union written by hand has no map behind it.
defineMachine({
  name: 'B',
  lifecycle: 'session',
  // @ts-expect-error events are declared with events()
  events: {} as { type: 'ADD'; n: number },
  context: { n: 0 },
  initial: 'idle',
  states: { idle: {} },
})

// No `events`, and a handler: the event is not declared.
defineMachine({
  name: 'C',
  lifecycle: 'session',
  context: { n: 0 },
  initial: 'idle',
  // @ts-expect-error a handler, and no events declared
  states: { idle: { on: { ADD: (ctx: { n: number }) => void ctx } } },
})

// No `events` and no handlers: a machine that only holds state.
defineMachine({
  name: 'D',
  lifecycle: 'shared',
  access: () => true,
  context: { n: 0 },
  initial: 'idle',
  states: { idle: {} },
  selectors: { n: (ctx) => ctx.n },
})

// A handler for an event the map does not declare.
defineMachine({
  name: 'E',
  lifecycle: 'session',
  events: events({ ADD: browserAllowed() }),
  context: { n: 0 },
  initial: 'idle',
  // @ts-expect-error REMOVE is not in the map
  states: { idle: { on: { ADD: (ctx) => void ctx, REMOVE: (ctx) => void ctx } } },
})

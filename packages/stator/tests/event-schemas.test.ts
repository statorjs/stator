import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { describeMachine } from '../src/engine/describe.ts'
import {
  type AnyMachineDef,
  createActor,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'

// A hand-written Standard Schema that counts its calls.
function schema<Out extends object, In = Out>(calls: { n: number }): StandardSchemaV1<In, Out> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) => {
        calls.n++
        return { value: value as Out }
      },
    },
  }
}

describe('events(): what a def carries', () => {
  const calls = { n: 0 }
  const add = schema<{ by: number }>(calls)
  const hook = schema<{ id: string }>(calls)

  const Counter = defineMachine({
    name: 'Counter',
    lifecycle: 'session',
    events: events({
      ADD: add,
      RESET: null,
      LOADED: serverOnly<{ n: number }>(),
      HOOK: serverOnly(hook),
    }),
    serverOnly: ['RESET', 'HOOK'],
    context: { n: 0 },
    initial: 'a',
    states: {
      a: {
        on: {
          ADD: (ctx, ev) => {
            ctx.n += ev.by
          },
          RESET: (ctx) => {
            ctx.n = 0
          },
          LOADED: (ctx, ev) => {
            ctx.n = ev.n
          },
        },
      },
    },
  })

  it('holds the schema of each declared event', () => {
    assert.deepEqual(Object.keys(Counter.events ?? {}), ['ADD', 'RESET', 'LOADED', 'HOOK'])
    assert.deepEqual(Counter.events?.ADD, { schema: add, payload: true, trust: 'client' })
    assert.equal(Counter.events?.ADD?.schema, add)
    // No payload, and named in the `serverOnly` list.
    assert.deepEqual(Counter.events?.RESET, { schema: null, payload: false, trust: 'server' })
    // `serverOnly<T>()`: a payload, typed, with no schema to run.
    assert.deepEqual(Counter.events?.LOADED, { schema: null, payload: true, trust: 'server' })
    assert.deepEqual(Counter.events?.HOOK, { schema: hook, payload: true, trust: 'server' })
  })

  it('adds the events marked serverOnly to the list, once each', () => {
    assert.deepEqual([...Counter.serverOnly].sort(), ['HOOK', 'LOADED', 'RESET'])
  })

  it('holds nothing when the events are a type only, or absent', () => {
    const Typed = defineMachine({
      name: 'Typed',
      lifecycle: 'session',
      events: {} as { type: 'GO' },
      context: {},
      initial: 'a',
      states: { a: {} },
    })
    const Bare = defineMachine({
      name: 'Bare',
      lifecycle: 'session',
      context: {},
      initial: 'a',
      states: { a: {} },
    })
    assert.equal(Typed.events, undefined)
    assert.equal('events' in Typed, false)
    assert.equal(Bare.events, undefined)
    assert.deepEqual(Typed.serverOnly, [])
  })

  it('declares an empty map with no argument', () => {
    const Empty = defineMachine({
      name: 'Empty',
      lifecycle: 'session',
      events: events(),
      context: {},
      initial: 'a',
      states: { a: {} },
    })
    assert.deepEqual(Empty.events, {})
  })

  it('keeps what a def declared when the def is spread into a new one', () => {
    // The list on a def is `string[]`, wider than a config's, hence the cast.
    const Copy = defineMachine({ ...(Counter as AnyMachineDef), name: 'Copy' })
    assert.equal(Copy.events?.ADD?.schema, add)
    assert.equal(Copy.events?.RESET?.trust, 'server')
    assert.notEqual(Copy.events, Counter.events)
    assert.deepEqual([...Copy.serverOnly].sort(), ['HOOK', 'LOADED', 'RESET'])
  })

  it('refuses a chart that names an event the map does not declare', () => {
    const define = (extra: object) =>
      defineMachine({
        name: 'Gappy',
        lifecycle: 'session',
        events: events({ GO: null }),
        context: {},
        initial: 'a',
        states: { a: { on: { GO: () => {} } } },
        ...extra,
      })
    assert.doesNotThrow(() => define({}))
    // Each of these gets past the types only with a cast or as a plain string.
    assert.throws(
      () => define({ states: { a: { on: { GO: () => {}, STOP: () => {}, AGAIN: () => {} } } } }),
      /machine "Gappy" names "AGAIN", "STOP" but its events\(\) map does not declare them/,
    )
    assert.throws(() => define({ on: { RESET: () => {} } }), /names "RESET" .* declare it/)
    assert.throws(
      () => define({ states: { a: { after: [{ delay: 1, send: { type: 'TICK' } }] } } }),
      /names "TICK"/,
    )
    assert.throws(
      () => define({ subscribes: [{ from: Counter, event: 'x', dispatch: 'HEARD' }] }),
      /names "HEARD"/,
    )
    assert.throws(() => define({ serverOnly: ['DONE'] }), /names "DONE"/)
  })

  it('does not check a machine whose map was taken out, as an island bundle’s is', () => {
    const Stripped = defineMachine({
      name: 'Stripped',
      lifecycle: 'session',
      events: events(),
      context: { n: 0 },
      initial: 'a',
      states: {
        a: {
          on: {
            GO: (ctx: { n: number }, ev: { by: number }) => {
              ctx.n += ev.by
            },
          } as never,
        },
      },
    })
    assert.deepEqual(Stripped.events, {})
    // And it runs: the engine never needed the map.
    const actor = createActor(Stripped)
    actor.send({ type: 'GO', by: 2 } as never)
    assert.equal(actor.getSnapshot().context.n, 2)
  })

  it('is never validated by the engine', () => {
    const actor = createActor(Counter)
    actor.send({ type: 'ADD', by: 2 })
    // Not what the schema would admit, and the engine does not ask it.
    actor.send({ type: 'ADD', by: '3' as unknown as number })
    actor.send({ type: 'LOADED', n: 7 })
    assert.equal(calls.n, 0)
    assert.equal(actor.getSnapshot().context.n, 7)
  })

  it('is described by the event types it declares', () => {
    assert.deepEqual(describeMachine(Counter).declared, ['ADD', 'HOOK', 'LOADED', 'RESET'])
    assert.deepEqual(describeMachine(Counter).serverOnly.sort(), ['HOOK', 'LOADED', 'RESET'])
  })
})

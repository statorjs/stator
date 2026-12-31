import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  browserAllowed,
  createActor,
  defineMachine,
  events,
  serverOnly,
} from '../src/engine/index.ts'
import { payload } from './helpers/payload.ts'

/**
 * A shared machine with an `access` rule lets browsers in, so each of its
 * events says who sends it: `browserAllowed(…)` or `serverOnly(…)`.
 */

const chart = {
  context: { n: 0 },
  initial: 'idle' as const,
  states: {
    idle: {
      on: {
        ADD: (ctx: { n: number }) => {
          ctx.n += 1
        },
      },
    },
  },
  selectors: {},
}

describe('an event that does not say who sends it', () => {
  it('is refused on a shared machine with an access rule, by name, with both ways to say', () => {
    assert.throws(
      () =>
        defineMachine({
          ...chart,
          name: 'Board',
          lifecycle: 'shared',
          access: () => true,
          // @ts-expect-error — the same refusal, in the editor
          events: events({ ADD: null, DONE: serverOnly() }),
        }),
      (err: Error) => {
        assert.match(err.message, /machine "Board" has an access rule/)
        assert.match(err.message, /one of its events does not say who sends it: ADD\./)
        assert.match(err.message, /ADD: browserAllowed\(schema\)/)
        assert.match(err.message, /ADD: serverOnly<Payload>\(\)/)
        assert.doesNotMatch(err.message, /DONE/)
        return true
      },
    )
  })

  it('is fine on a shared machine no browser reaches', () => {
    const Closed = defineMachine({
      ...chart,
      name: 'Closed',
      lifecycle: 'shared',
      events: events({ ADD: null }),
    })
    assert.equal(Closed.events.ADD?.trust, 'client')
  })

  it('is fine on a session machine, which only its own session reaches', () => {
    const Mine = defineMachine({
      ...chart,
      name: 'Mine',
      lifecycle: 'session',
      events: events({ ADD: null }),
    })
    assert.equal(Mine.events.ADD?.trust, 'client')
  })
})

describe('browserAllowed()', () => {
  it('marks an event a browser may send, with a schema or with no payload', () => {
    const Board = defineMachine({
      name: 'Board',
      lifecycle: 'shared',
      access: () => true,
      events: events({
        ADD: browserAllowed(payload<{ by: number }>()),
        CLEAR: browserAllowed(),
        SETTLED: serverOnly<{ total: number }>(),
      }),
      context: { n: 0 },
      initial: 'idle',
      states: {
        idle: {
          on: {
            ADD: (ctx, ev) => {
              ctx.n += ev.by
            },
            CLEAR: (ctx) => {
              ctx.n = 0
            },
            SETTLED: (ctx, ev) => {
              ctx.n = ev.total
            },
          },
        },
      },
      selectors: {},
    })
    assert.deepEqual(
      Object.fromEntries(Object.entries(Board.events).map(([type, def]) => [type, def.trust])),
      { ADD: 'client', CLEAR: 'client', SETTLED: 'server' },
    )
    assert.equal(Board.events.ADD?.payload, true)
    assert.equal(Board.events.CLEAR?.payload, false)
    assert.deepEqual(Board.serverOnly, ['SETTLED'])

    const actor = createActor(Board).start()
    actor.send({ type: 'ADD', by: 2 })
    actor.send({ type: 'ADD', by: 3 })
    assert.equal(actor.getSnapshot().context.n, 5)
    actor.send({ type: 'CLEAR' })
    assert.equal(actor.getSnapshot().context.n, 0)
  })

  it('may be written on a session machine, where it changes nothing', () => {
    const Mine = defineMachine({
      ...chart,
      name: 'Mine',
      lifecycle: 'session',
      events: events({ ADD: browserAllowed() }),
    })
    assert.equal(Mine.events.ADD?.trust, 'client')
  })
})

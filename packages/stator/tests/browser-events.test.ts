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
 * Each of a machine's events says who sends it: `browserAllowed(…)` or
 * `serverOnly(…)`.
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
  const refusedFor = (config: { lifecycle: 'session' | 'shared'; access?: () => boolean }) =>
    assert.throws(
      () =>
        defineMachine({
          ...chart,
          name: 'Board',
          ...config,
          // @ts-expect-error — the same refusal, in the editor
          events: events({ ADD: null, DONE: serverOnly() }),
        }),
      (err: Error) => {
        assert.match(
          err.message,
          /machine "Board" has an event that does not say who sends it: ADD\./,
        )
        assert.match(err.message, /ADD: browserAllowed\(schema\)/)
        assert.match(err.message, /ADD: serverOnly<Payload>\(\)/)
        assert.doesNotMatch(err.message, /DONE/)
        return true
      },
    )

  it('is refused on a shared machine with an access rule, by name, with both ways to say', () => {
    refusedFor({ lifecycle: 'shared', access: () => true })
  })

  it('is refused on a shared machine no browser reaches', () => {
    refusedFor({ lifecycle: 'shared' })
  })

  it('is refused on a session machine, where an effect’s answer is as open as a click', () => {
    refusedFor({ lifecycle: 'session' })
  })

  it('names every one of them', () => {
    assert.throws(
      () =>
        defineMachine({
          ...chart,
          name: 'Two',
          lifecycle: 'session',
          // @ts-expect-error — neither says
          events: events({ ADD: null, DONE: payload<{ n: number }>() }),
        }),
      /machine "Two" has 2 events that do not say who sends them: ADD, DONE\./,
    )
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

  it('marks a session machine’s event the same way', () => {
    const Mine = defineMachine({
      ...chart,
      name: 'Mine',
      lifecycle: 'session',
      events: events({ ADD: browserAllowed() }),
    })
    assert.equal(Mine.events.ADD?.trust, 'client')
  })
})

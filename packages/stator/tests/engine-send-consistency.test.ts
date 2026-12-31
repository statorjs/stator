import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  browserAllowed,
  createActor,
  defineMachine,
  type EffectInvocation,
  events,
} from '../src/engine/index.ts'

function chart(payload?: () => Record<string, unknown>) {
  return defineMachine({
    name: 'Chart',
    lifecycle: 'shared',
    access: () => true,
    events: events({ GO: browserAllowed(), ON: browserAllowed(), BREAK: browserAllowed() }),
    emits: { WENT: payload ? { payload } : null },
    context: { n: 0 },
    initial: 'a',
    states: {
      a: {
        on: {
          GO: {
            to: 'b',
            emit: 'WENT',
            do: (ctx) => {
              ctx.n += 1
            },
            effect: async () => null,
          },
          BREAK: () => {
            throw new Error('action failed')
          },
        },
      },
      b: { entry: async () => null, on: { ON: { to: 'c' } } },
      c: { entry: async () => null },
    },
    selectors: {},
  })
}

/** An actor with a host that records what the engine tells it. */
function hosted(def: ReturnType<typeof chart>) {
  const log: string[] = []
  const effects: EffectInvocation[] = []
  const actor = createActor(def, {
    onStateEnter: (state) => log.push(`enter ${state}`),
    onStateExit: (state) => log.push(`exit ${state}`),
    onEffect: (invocation) => effects.push(invocation),
  }).start()
  log.length = 0
  return { actor, log, effects }
}

describe('engine: a send leaves the actor consistent', () => {
  it('finishes the transition when an emit listener throws', () => {
    const { actor, log, effects } = hosted(chart())
    actor.on('WENT', () => {
      throw new Error('listener failed')
    })

    assert.throws(() => actor.send({ type: 'GO' }), /listener failed/)

    // The transition committed, so everything that follows a commit happened:
    // the host heard the exit and the entry, and both effects were scheduled.
    assert.deepStrictEqual(actor.getSnapshot().value, ['b'])
    assert.deepStrictEqual(log, ['exit a', 'enter b'])
    assert.deepStrictEqual(
      effects.map((e) => e.kind),
      ['transition', 'entry'],
    )
    assert.equal(actor.getCommitCount(), 1)
  })

  it('commits nothing when an emit payload throws', () => {
    const { actor, log, effects } = hosted(
      chart(() => {
        throw new Error('payload failed')
      }),
    )

    assert.throws(() => actor.send({ type: 'GO' }), /payload failed/)

    assert.deepStrictEqual(actor.getSnapshot().value, ['a'])
    assert.deepStrictEqual(actor.getSnapshot().context, { n: 0 })
    assert.deepStrictEqual(log, [])
    assert.equal(effects.length, 0)
    assert.equal(actor.getCommitCount(), 0)
  })

  it('counts no commit when an action throws', () => {
    const { actor } = hosted(chart())

    assert.throws(() => actor.send({ type: 'BREAK' }), /action failed/)

    assert.deepStrictEqual(actor.getSnapshot().context, { n: 0 })
    assert.equal(actor.getCommitCount(), 0)
  })

  it('settles a transition before a listener can send to the same actor', () => {
    const { actor, log } = hosted(chart())
    let inner: unknown
    actor.on('WENT', () => {
      inner = actor.send({ type: 'ON' })
    })

    actor.send({ type: 'GO' })

    // The inner send saw state `b` fully entered, so `b` is left before `c`
    // is entered, and the pending entry effect is the one `c` scheduled.
    assert.deepStrictEqual(inner, { committed: true })
    assert.deepStrictEqual(actor.getSnapshot().value, ['c'])
    assert.deepStrictEqual(log, ['exit a', 'enter b', 'exit b', 'enter c'])
    const pending = actor.getSnapshot().pendingEntry
    assert.ok(pending)
    assert.equal(actor.settleEntry(pending.effectId), true)
  })
})

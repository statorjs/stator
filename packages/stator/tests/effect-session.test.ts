import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '../src/engine/actor.ts'
import type { EffectInvocation, EffectSession } from '../src/engine/types.ts'
import { browserAllowed, defineMachine, events, serverOnly } from '../src/server/define-machine.ts'
import { scheduleSessionEffects, wireAppEffects } from '../src/server/effects.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { CLAIMS_KEY } from '../src/server/session.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { payload } from './helpers/payload.ts'

/**
 * `meta.session` — the session an effect runs for, so an entry effect can
 * reload a durable fact by identity after a fresh start or a snapshot reset
 * with no client round trip. Set by the server host for session machines;
 * absent for shared machines and for the engine's local default scheduling.
 */

type Events = { type: 'LOADED'; who: string } | { type: 'PING' }
type Me = { userId: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('meta.session on effects', () => {
  it('engine: the host merges the session it passes to run() into meta; none ⇒ undefined', async () => {
    const seen: Array<EffectSession | undefined> = []
    const def = defineMachine({
      name: 'Probe',
      lifecycle: 'session',
      events: events({ LOADED: payload<{ who: string }>(), PING: null }),
      context: {},
      initial: 'loading',
      states: {
        loading: {
          entry: async (_ctx, meta): Promise<Events | null> => {
            seen.push(meta.session)
            return null
          },
        },
      },
      selectors: {},
    })
    const invocations: EffectInvocation[] = []
    createActor(def, { onEffect: (inv) => invocations.push(inv) }).start()
    assert.equal(invocations.length, 1)
    await invocations[0]!.run(undefined)
    await invocations[0]!.run(undefined, { claims: <T>() => ({ userId: 'u1' }) as T })
    assert.equal(seen[0], undefined)
    // The session's id is its credential, and an effect is not handed it.
    assert.equal('id' in (seen[1] ?? {}), false)
    assert.deepStrictEqual(seen[1]?.claims<Me>(), { userId: 'u1' })
  })

  it('server: a session machine entry effect sees the session id and its claims', async () => {
    const persistence = new InMemoryStore()
    await persistence.set('s1', CLAIMS_KEY, { userId: 'u1' })
    let session: EffectSession | undefined
    const Cart = defineMachine({
      name: 'CartMachine',
      lifecycle: 'session',
      events: events({ LOADED: payload<{ who: string }>(), PING: null }),
      context: { who: '' },
      initial: 'loading',
      states: {
        loading: {
          entry: async (_ctx, meta): Promise<Events | null> => {
            session = meta.session
            return { type: 'LOADED', who: meta.session?.claims<Me>()?.userId ?? 'nobody' }
          },
          on: {
            LOADED: {
              to: 'ready',
              do: (ctx, ev) => {
                ctx.who = ev.who
              },
            },
          },
        },
        ready: {},
      },
      selectors: {},
    })
    const store = new MachineStore([Cart], persistence)
    const runtime = new SessionRuntime('s1', store)
    await runtime.loadGraph([Cart])
    await runtime.persistTouched(new Set(['CartMachine']))
    scheduleSessionEffects(runtime, store, 's1')
    runtime.dispose()
    await sleep(50)
    assert.equal('id' in (session ?? {}), false)
    assert.deepStrictEqual(session?.claims<Me>(), { userId: 'u1' })
    // The completion re-entered the session: the durable fact was reloaded by identity.
    const snap = (await persistence.get('s1', 'CartMachine')) as {
      value: string[]
      context: { who: string }
    }
    assert.deepStrictEqual(snap.value, ['ready'])
    assert.equal(snap.context.who, 'u1')
  })

  it('server: a shared machine effect has no session', async () => {
    let session: EffectSession | undefined | 'unset' = 'unset'
    const Tally = defineMachine({
      name: 'TallyMachine',
      lifecycle: 'shared',
      access: () => true,
      events: events({ LOADED: serverOnly<{ who: string }>(), PING: browserAllowed() }),
      context: { n: 0 },
      initial: 'ready',
      states: {
        ready: {
          on: {
            PING: {
              do: (ctx) => {
                ctx.n += 1
              },
              effect: async (_ctx, _ev, meta) => {
                session = meta.session
                return null
              },
            },
          },
        },
      },
      selectors: {},
    })
    const store = new MachineStore([Tally], new InMemoryStore())
    wireAppEffects(store)
    await store.bootSharedMachines()
    await dispatchShared(store, Tally, { type: 'PING' })
    await sleep(20)
    assert.equal(session, undefined)
  })
})

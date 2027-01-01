// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { match } from '../src/template/conditional.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import { payload } from './helpers/payload.ts'

/**
 * Regression for FINDINGS #3 (spec: conditional-arm-interiors-are-second-class).
 * A live connection keeps a long-lived runtime; fan-out `rehydrate()`s a touched
 * session machine (new actor, old one stopped). recompute re-evaluates registered
 * LEAF bindings against the fresh proxy — but when a branch key flips it
 * RE-RENDERS the arm body, whose nested `read()` uses the render-time closure
 * proxy, frozen at connect-time. So a `read()` inside a `match` arm renders stale
 * on the first data arrival. It must resolve the CURRENT proxy instead.
 */

function makeM() {
  return defineMachine({
    name: 'M',
    lifecycle: 'session',
    events: events({ LOADED: browserAllowed(payload<{ temp: number }>()) }),
    context: { status: 'loading' as 'loading' | 'ready', temp: 0 },
    initial: 'loading',
    states: {
      loading: {
        on: {
          LOADED: {
            to: 'ready',
            do: (c, e) => {
              c.status = 'ready'
              c.temp = e.temp
            },
          },
        },
      },
      ready: {},
    },
    selectors: { status: (c) => c.status, temp: (c) => String(c.temp) },
  })
}

describe('read() inside a re-rendered arm is fresh on fan-out (FINDINGS #3)', () => {
  it('a match arm flipping loading->ready via fan-out carries FRESH nested-read data', async () => {
    const M = makeM()
    const store = new MachineStore([M], new InMemoryStore())
    await store.bootSharedMachines()
    const sid = 's1'

    // Connection runtime: renders at 'loading'. The ready-arm renderer closes
    // over THIS runtime's proxy.
    const conn = new SessionRuntime(sid, store)
    await conn.loadGraph([M])
    const m = conn.proxyFor('M') as InstanceOf<ReturnType<typeof makeM>>
    const state = createRenderState(sid, 'GET /')
    runInRender(
      state,
      () =>
        html`${match(
          read(m, (s) => s.status),
          {
            loading: () => html`loading`,
            ready: () => html`temp:${read(m, (s) => s.temp)}`,
          },
        )}`,
    )

    // Another runtime advances the machine to ready+data and persists it (a POST
    // or an effect completion in the real system).
    const worker = new SessionRuntime(sid, store)
    await worker.loadGraph([M])
    const touched = worker.processEvent('M', { type: 'LOADED', temp: 28 })
    await worker.persistTouched(touched)

    // Fan-out rehydrates the connection's actor from the store, then recomputes.
    await conn.rehydrate('M')
    const patches = recompute(state, 'M', conn)

    // The branch flipped loading->ready; the temp slot inside its html patch must
    // carry the fresh 28, not the stale 0 from the connect-time proxy.
    const branch = patches.find((p) => p.op === 'html')
    assert.notEqual(branch, undefined)
    assert.ok(String(branch!.value).includes('>28</span>'))
    assert.ok(!String(branch!.value).includes('>0</span>'))
  })

  it('a plain property read inside the arm is as fresh as a read()', async () => {
    const M = makeM()
    const store = new MachineStore([M], new InMemoryStore())
    await store.bootSharedMachines()
    const sid = 's2'

    const conn = new SessionRuntime(sid, store)
    await conn.loadGraph([M])
    const m = conn.proxyFor('M') as InstanceOf<ReturnType<typeof makeM>>
    const state = createRenderState(sid, 'GET /')
    runInRender(
      state,
      () =>
        html`${match(
          read(m, (s) => s.status),
          {
            loading: () => html`loading`,
            // What a pre-filled input does: value={m.temp}, with no read().
            ready: () => html`<input value="${m.temp}" data-state="${m.state}" />`,
          },
        )}`,
    )

    const worker = new SessionRuntime(sid, store)
    await worker.loadGraph([M])
    const touched = worker.processEvent('M', { type: 'LOADED', temp: 28 })
    await worker.persistTouched(touched)

    await conn.rehydrate('M')
    const patches = recompute(state, 'M', conn)

    const branch = patches.find((p) => p.op === 'html')
    assert.notEqual(branch, undefined)
    assert.ok(String(branch!.value).includes('value="28"'), String(branch!.value))
    assert.ok(String(branch!.value).includes('data-state="ready"'), String(branch!.value))
  })

  it('outside a render, a replaced proxy still reads its own actor', async () => {
    const M = makeM()
    const store = new MachineStore([M], new InMemoryStore())
    await store.bootSharedMachines()
    const conn = new SessionRuntime('s3', store)
    await conn.loadGraph([M])
    const m = conn.proxyFor('M') as InstanceOf<ReturnType<typeof makeM>>
    assert.equal(m.temp, '0')
    assert.equal(m.state, 'loading')
  })
})

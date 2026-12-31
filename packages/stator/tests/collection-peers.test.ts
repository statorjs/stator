// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { type Collection, collection, resetCollections } from '../src/collection/collection.ts'
import { createActor } from '../src/engine/index.ts'
import {
  type AnyMachineDef,
  browserAllowed,
  defineMachine,
  events,
  serverOnly,
} from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { defineRoute } from '../src/server/routing.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { registerConnection, unregisterConnection } from '../src/server/sse.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

/**
 * A collection in `peers`: a guard, an action and a selector read it through a
 * view that cannot write, and a collection refuses a write made while a
 * machine is handling an event.
 */

type Robot = { fault: boolean }

const settled = () => new Promise<void>((done) => setTimeout(done, 5))

describe('a machine reads a collection through peers', () => {
  let robots: Collection<Robot, 'robots'>

  const makeAlerts = () =>
    defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      peers: [robots],
      events: events({
        CHECK: browserAllowed(payload<{ id: string }>()),
        TAMPER: browserAllowed(),
      }),
      context: { checked: [] as string[] },
      initial: 'on',
      states: {
        on: {
          on: {
            CHECK: {
              when: (_c, e, { peers }) => peers.robots.get(e.id)?.fault === true,
              do: (c, e) => void c.checked.push(e.id),
            },
            TAMPER: { do: () => robots.set('r9', { fault: true }) },
          },
        },
      },
      selectors: {
        checked: (c) => c.checked.join(','),
        faulty: (_c, { peers }) =>
          peers.robots
            .keys()
            .filter((k) => peers.robots.get(k)?.fault)
            .join(','),
        loaded: (_c, { peers }) => peers.robots.ready && !peers.robots.stale,
      },
    })

  async function start(...defs: AnyMachineDef[]) {
    const store = new MachineStore(defs, new InMemoryStore())
    await store.bootSharedMachines()
    return store
  }
  const alertsOf = (store: MachineStore) =>
    store.sharedInstance('Alerts')!.proxy as unknown as InstanceOf<ReturnType<typeof makeAlerts>>

  beforeEach(() => {
    resetCollections()
    robots = collection<Robot, 'robots'>({ name: 'robots' })
  })

  it('a guard reads a record through the view', async () => {
    const Alerts = makeAlerts()
    const store = await start(Alerts)
    robots.set('r1', { fault: false })
    robots.set('r2', { fault: true })
    assert.equal(
      (await dispatchShared(store, Alerts, { type: 'CHECK', id: 'r1' })).committed,
      false,
    )
    assert.equal((await dispatchShared(store, Alerts, { type: 'CHECK', id: 'r2' })).committed, true)
    assert.equal(alertsOf(store).checked, 'r2')
  })

  it('a selector reads the records and the status, live', async () => {
    const store = await start(makeAlerts())
    assert.equal(alertsOf(store).loaded, false)
    robots.set('r1', { fault: true })
    assert.equal(alertsOf(store).faulty, 'r1')
    assert.equal(alertsOf(store).loaded, true)
    robots.markStale()
    assert.equal(alertsOf(store).loaded, false)
  })

  it('the view has nothing that writes', async () => {
    const seen: string[][] = []
    const Probe = defineMachine({
      name: 'Probe',
      lifecycle: 'shared',
      access: () => true,
      peers: [robots],
      events: events({ LOOK: browserAllowed() }),
      context: {},
      initial: 'on',
      states: {
        on: {
          on: { LOOK: { do: (_c, _e, { peers }) => void seen.push(Object.keys(peers.robots)) } },
        },
      },
    })
    const store = await start(Probe)
    await dispatchShared(store, Probe, { type: 'LOOK' })
    assert.deepEqual(seen[0]!.sort(), ['get', 'keys', 'ready', 'stale'])
  })

  it('a write while a machine handles an event is refused', async () => {
    const Alerts = makeAlerts()
    const store = await start(Alerts)
    await assert.rejects(
      dispatchShared(store, Alerts, { type: 'TAMPER' }),
      /collection "robots" was written while a machine was handling an event/,
    )
    assert.equal(robots.has('r9'), false)
    // Outside a transition the same write is fine.
    robots.set('r9', { fault: true })
    assert.equal(robots.has('r9'), true)
  })

  it('an app effect writes, though the send that started it is still running', async () => {
    const Loader = defineMachine({
      name: 'Loader',
      lifecycle: 'shared',
      access: () => true,
      events: events({ LOAD: browserAllowed(), LOADED: serverOnly() }),
      context: {},
      initial: 'idle',
      states: {
        idle: { on: { LOAD: { to: 'loading' } } },
        loading: {
          entry: async () => {
            robots.set('r1', { fault: false })
            return { type: 'LOADED' as const }
          },
          on: { LOADED: { to: 'idle' } },
        },
      },
    })
    const { wireAppEffects } = await import('../src/server/effects.ts')
    const store = new MachineStore([Loader], new InMemoryStore())
    wireAppEffects(store)
    await store.bootSharedMachines()
    await dispatchShared(store, Loader, { type: 'LOAD' })
    await settled()
    assert.deepEqual(robots.get('r1'), { fault: false })
  })

  it('a bare actor resolves a collection peer with no resolver', () => {
    robots.set('r2', { fault: true })
    const actor = createActor(makeAlerts()).start()
    actor.send({ type: 'CHECK', id: 'r2' })
    assert.deepEqual(actor.getSnapshot().context.checked, ['r2'])
  })

  it('a page reading the machine is re-run when the collection changes', async () => {
    const store = await start(makeAlerts())
    const runtime = new SessionRuntime('s1', store)
    const state = createRenderState('s1', 'GET /')
    runInRender(state, () => html`<b>${read(alertsOf(store), (a) => a.faulty)}</b>`)
    const sent: Patch[][] = []
    const conn = registerConnection({
      sessionId: 's1',
      routeKey: 'GET /',
      route: defineRoute({ machines: [], live: true, render: () => html`<p></p>` }),
      request: {} as never,
      runtime,
      renderState: state,
      send: async (data: string) => {
        sent.push((JSON.parse(data) as { patches: Patch[] }).patches)
      },
    })
    try {
      robots.set('r1', { fault: true })
      await settled()
      assert.equal(sent.length, 1)
      assert.equal((sent[0]![0] as { value: string }).value, 'r1')
    } finally {
      unregisterConnection(conn.id)
    }
  })

  it('a session machine may name a collection in peers', async () => {
    const Mine = defineMachine({
      name: 'Mine',
      lifecycle: 'session',
      peers: [robots],
      context: {},
      initial: 'on',
      states: { on: {} },
      selectors: { count: (_c, { peers }) => peers.robots.keys().length },
    })
    const store = await start(Mine)
    const runtime = new SessionRuntime('s1', store)
    await runtime.loadGraph([Mine])
    robots.set('r1', { fault: false })
    assert.equal((runtime.proxyFor('Mine') as InstanceOf<typeof Mine>).count, 1)
  })

  it('a machine and a collection may not share a name in peers', () => {
    const Robots = defineMachine({
      name: 'robots',
      lifecycle: 'shared',
      access: () => true,
      context: {},
      initial: 'on',
      states: { on: {} },
    })
    assert.throws(
      () =>
        defineMachine({
          name: 'Both',
          lifecycle: 'shared',
          access: () => true,
          peers: [Robots, robots],
          context: {},
          initial: 'on',
          states: { on: {} },
        }),
      /both named "robots"/,
    )
  })
})

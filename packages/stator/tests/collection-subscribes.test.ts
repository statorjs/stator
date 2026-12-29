// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { type Collection, collection, resetCollections } from '../src/collection/collection.ts'
import { type AnyMachineDef, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { defineRoute } from '../src/server/routing.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemorySharedStore } from '../src/server/shared-store.ts'
import { registerConnection, unregisterConnection } from '../src/server/sse.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

/**
 * A collection as a subscription's source. A shared machine is delivered the
 * keys that changed, once per flush, and reads the records from the
 * collection.
 */

type Robot = { fault: boolean }
type Keys = { changed: string[]; removed: string[] }

const settled = () => new Promise<void>((done) => setTimeout(done, 5))

describe('a machine subscribes to a collection', () => {
  let robots: Collection<Robot>

  // Counts faults among the robots it has been told about.
  const makeAlerts = (opts: { persist?: boolean } = {}) =>
    defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      persist: opts.persist ?? false,
      events: events({ ROBOTS_CHANGED: payload<Keys>() }),
      context: { batches: [] as Keys[], faulty: [] as string[] },
      initial: 'watching',
      subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }],
      states: {
        watching: {
          on: {
            ROBOTS_CHANGED: {
              do: (c, e) => {
                c.batches.push({ changed: e.changed, removed: e.removed })
                c.faulty = robots.keys().filter((k) => robots.get(k)?.fault)
              },
            },
          },
        },
      },
      emits: { ALERTS_MOVED: {} },
      selectors: { batches: (c) => c.batches, faulty: (c) => c.faulty.join(',') },
    })

  async function start(...defs: AnyMachineDef[]) {
    const sharedStore = new InMemorySharedStore()
    const store = new MachineStore(defs, new InMemoryStore(), { sharedStore })
    await store.bootSharedMachines()
    const alerts = () =>
      store.sharedInstance('Alerts')!.proxy as unknown as InstanceOf<ReturnType<typeof makeAlerts>>
    return { store, sharedStore, alerts }
  }

  beforeEach(() => {
    resetCollections()
    robots = collection<Robot>({ name: 'robots' })
  })

  it('is delivered the changed and removed keys, once per flush', async () => {
    const { alerts } = await start(makeAlerts())
    robots.set('r1', { fault: false })
    robots.set('r2', { fault: true })
    await settled()
    assert.deepEqual(alerts().batches, [{ changed: ['r1', 'r2'], removed: [] }])
    assert.equal(alerts().faulty, 'r2')

    robots.delete('r2')
    await settled()
    assert.deepEqual(alerts().batches[1], { changed: [], removed: ['r2'] })
    assert.equal(alerts().faulty, '')
  })

  it('is told what the collection already holds when it is wired', async () => {
    robots.set('r1', { fault: true })
    robots.set('r2', { fault: false })
    await settled()
    const { alerts } = await start(makeAlerts())
    assert.deepEqual(alerts().batches, [{ changed: ['r1', 'r2'], removed: [] }])
    assert.equal(alerts().faulty, 'r1')
  })

  it('is told nothing at wiring by a collection that has not loaded', async () => {
    const { alerts } = await start(makeAlerts())
    assert.deepEqual(alerts().batches, [])
    robots.markReady()
    await settled()
    assert.deepEqual(alerts().batches, [{ changed: [], removed: [] }])
  })

  it('a store built later takes the place of the one before it', async () => {
    const first = await start(makeAlerts())
    robots.set('r1', { fault: false })
    await settled()
    const second = await start(makeAlerts())
    assert.equal(second.alerts().batches.length, 1)
    robots.set('r2', { fault: false })
    await settled()
    assert.equal(first.alerts().batches.length, 1)
    assert.equal(second.alerts().batches.length, 2)
  })

  it('a dispatch function maps the change to an event, or to nothing', async () => {
    const Watcher = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      events: events({ FAULT: payload<{ ids: string[] }>() }),
      context: { seen: [] as string[][] },
      initial: 'on',
      subscribes: [
        {
          from: robots,
          dispatch: (change) => {
            const ids = change.changed.filter((k) => robots.get(k)?.fault)
            return ids.length > 0 ? { type: 'FAULT', ids } : null
          },
        },
      ],
      states: { on: { on: { FAULT: { do: (c, e) => void c.seen.push(e.ids) } } } },
      selectors: { seen: (c) => c.seen },
    })
    const { store } = await start(Watcher)
    const seen = () =>
      (store.sharedInstance('Alerts')!.proxy as unknown as InstanceOf<typeof Watcher>).seen
    robots.set('r1', { fault: false })
    await settled()
    assert.deepEqual(seen(), [])
    robots.set('r1', { fault: true })
    robots.set('r2', { fault: true })
    await settled()
    assert.deepEqual(seen(), [['r1', 'r2']])
  })

  it('persists a machine that committed, and not one that refused', async () => {
    const Picky = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({ ROBOTS_CHANGED: payload<Keys>() }),
      context: { n: 0 },
      initial: 'on',
      subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }],
      states: {
        on: {
          on: {
            ROBOTS_CHANGED: {
              when: (_c, e) => e.changed.some((k) => robots.get(k)?.fault),
              do: (c) => void c.n++,
            },
          },
        },
      },
      selectors: { n: (c) => c.n },
    })
    const { sharedStore } = await start(Picky)
    robots.set('r1', { fault: false })
    await settled()
    assert.equal(await sharedStore.loadAppMachine('Alerts'), null)
    robots.set('r1', { fault: true })
    await settled()
    const saved = (await sharedStore.loadAppMachine('Alerts')) as { context: { n: number } }
    assert.equal(saved.context.n, 1)
  })

  it('a machine downstream of the subscriber is reached in the same delivery', async () => {
    const Alerts = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      events: events({ ROBOTS_CHANGED: payload<Keys>() }),
      context: {},
      initial: 'on',
      subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }],
      emits: { RAISED: {} },
      states: { on: { on: { ROBOTS_CHANGED: { emit: 'RAISED' } } } },
    })
    const Pager = defineMachine({
      name: 'Pager',
      lifecycle: 'shared',
      access: () => true,
      events: events({ PAGE: null }),
      context: { pages: 0 },
      initial: 'on',
      subscribes: [{ from: Alerts, event: 'RAISED', dispatch: 'PAGE' }],
      states: { on: { on: { PAGE: { do: (c) => void c.pages++ } } } },
      selectors: { pages: (c) => c.pages },
    })
    const { store } = await start(Alerts, Pager)
    robots.set('r1', { fault: true })
    await settled()
    assert.equal(
      (store.sharedInstance('Pager')!.proxy as unknown as InstanceOf<typeof Pager>).pages,
      1,
    )
  })

  it('a page is sent the record and the machine that reacted in one message', async () => {
    const { store, alerts } = await start(makeAlerts())
    const runtime = new SessionRuntime('s1', store)
    const state = createRenderState('s1', 'GET /')
    runInRender(
      state,
      () =>
        html`<p>${read(robots.entry('r1'), (r) => (r?.fault ? 'fault' : 'ok'))}</p>
          <b>${read(alerts(), (a) => a.faulty)}</b>`,
    )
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
      await settled()
      assert.equal(sent.length, 1)
      assert.deepEqual(
        sent[0]!.map((p) => (p as { value: string }).value),
        ['fault', 'r1'],
      )
    } finally {
      unregisterConnection(conn.id)
    }
  })

  it('a session machine may not subscribe to a collection', () => {
    const Mine = defineMachine({
      name: 'Mine',
      lifecycle: 'session',
      events: events({ ROBOTS_CHANGED: null }),
      context: {},
      initial: 'on',
      subscribes: [{ from: robots, dispatch: 'ROBOTS_CHANGED' }],
      states: { on: {} },
    })
    assert.throws(
      () => new MachineStore([Mine], new InMemoryStore()),
      /session machine "Mine" subscribes to collection "robots"/,
    )
  })

  it('an event field on a collection subscription is refused', () => {
    assert.throws(
      () =>
        defineMachine({
          name: 'Alerts',
          lifecycle: 'shared',
          access: () => true,
          events: events({ ROBOTS_CHANGED: null }),
          context: {},
          initial: 'on',
          // @ts-expect-error a collection has no emits to name
          subscribes: [{ from: robots, event: 'CHANGED', dispatch: 'ROBOTS_CHANGED' }],
          states: { on: {} },
        }),
      /has no emits to name/,
    )
  })
})

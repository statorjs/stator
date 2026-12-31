// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { type Collection, collection, resetCollections } from '../src/collection/collection.ts'
import { defineFlow, type FlowDef, to } from '../src/engine/flow.ts'
import { type AnyMachineDef, browser, defineMachine, events } from '../src/server/define-machine.ts'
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
 * A collection as a flow's source. The flow is told the keys that changed,
 * once per flush, and the machine it sends to reads the records from the
 * collection.
 */

type Robot = { fault: boolean }
type Keys = { changed: string[]; removed: string[] }

const settled = () => new Promise<void>((done) => setTimeout(done, 5))

describe('a flow that hears a collection', () => {
  let robots: Collection<Robot>

  // Counts faults among the robots it has been told about.
  const makeAlerts = (opts: { persist?: boolean } = {}) =>
    defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      persist: opts.persist ?? false,
      events: events({ ROBOTS_CHANGED: browser(payload<Keys>()) }),
      context: { batches: [] as Keys[], faulty: [] as string[] },
      initial: 'watching',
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

  /** Tell a machine of every change, as the keys written and removed. */
  const tells = (machine: AnyMachineDef) =>
    defineFlow({
      from: robots,
      event: 'changed',
      send: (change) =>
        to(machine as ReturnType<typeof makeAlerts>, {
          type: 'ROBOTS_CHANGED',
          changed: [...change.changed],
          removed: [...change.removed],
        }),
    })

  /** Start the machines, with a flow that tells the first of every change
   *  unless the test brings flows of its own. */
  async function start(defs: AnyMachineDef[], flows?: FlowDef[]) {
    const sharedStore = new InMemorySharedStore()
    const store = new MachineStore(defs, new InMemoryStore(), {
      sharedStore,
      flows: (flows ?? [tells(defs[0] as AnyMachineDef)]).map((flow, i) => ({
        name: `test.flow${i}`,
        flow,
      })),
    })
    await store.bootSharedMachines()
    const alerts = () =>
      store.sharedInstance('Alerts')!.proxy as unknown as InstanceOf<ReturnType<typeof makeAlerts>>
    return { store, sharedStore, alerts }
  }

  beforeEach(() => {
    resetCollections()
    robots = collection<Robot>({ name: 'robots' })
  })

  it('is told the changed and removed keys, once per flush', async () => {
    const { alerts } = await start([makeAlerts()])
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

  it('is told what the collection already holds when the app starts', async () => {
    robots.set('r1', { fault: true })
    robots.set('r2', { fault: false })
    await settled()
    const { alerts } = await start([makeAlerts()])
    assert.deepEqual(alerts().batches, [{ changed: ['r1', 'r2'], removed: [] }])
    assert.equal(alerts().faulty, 'r1')
  })

  it('is told nothing at the start by a collection that has not loaded', async () => {
    const { alerts } = await start([makeAlerts()])
    assert.deepEqual(alerts().batches, [])
    robots.markReady()
    await settled()
    assert.deepEqual(alerts().batches, [{ changed: [], removed: [] }])
  })

  it('a store built later takes the place of the one before it', async () => {
    const first = await start([makeAlerts()])
    robots.set('r1', { fault: false })
    await settled()
    const second = await start([makeAlerts()])
    assert.equal(second.alerts().batches.length, 1)
    robots.set('r2', { fault: false })
    await settled()
    assert.equal(first.alerts().batches.length, 1)
    assert.equal(second.alerts().batches.length, 2)
  })

  it('maps the change to an event, or sends nothing', async () => {
    const Watcher = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      events: events({ FAULT: browser(payload<{ ids: string[] }>()) }),
      context: { seen: [] as string[][] },
      initial: 'on',
      states: { on: { on: { FAULT: { do: (c, e) => void c.seen.push(e.ids) } } } },
      selectors: { seen: (c) => c.seen },
    })
    const faults = defineFlow({
      from: robots,
      event: 'changed',
      when: (change) => {
        const ids = change.changed.filter((k) => robots.get(k)?.fault)
        return ids.length > 0 && ids
      },
      send: (_change, _helpers, ids) => to(Watcher, { type: 'FAULT', ids }),
    })
    const { store } = await start([Watcher], [faults])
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

  it('saves a machine that committed, and not one that refused', async () => {
    const Picky = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      persist: true,
      events: events({ ROBOTS_CHANGED: browser(payload<Keys>()) }),
      context: { n: 0 },
      initial: 'on',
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
    const { sharedStore } = await start([Picky])
    robots.set('r1', { fault: false })
    await settled()
    assert.equal(await sharedStore.loadAppMachine('Alerts'), null)
    robots.set('r1', { fault: true })
    await settled()
    const saved = (await sharedStore.loadAppMachine('Alerts')) as { context: { n: number } }
    assert.equal(saved.context.n, 1)
  })

  it('a machine a second flow sends to is reached in the same delivery', async () => {
    const Alerts = defineMachine({
      name: 'Alerts',
      lifecycle: 'shared',
      access: () => true,
      events: events({ ROBOTS_CHANGED: browser(payload<Keys>()) }),
      context: {},
      initial: 'on',
      emits: { RAISED: {} },
      states: { on: { on: { ROBOTS_CHANGED: { emit: 'RAISED' } } } },
    })
    const Pager = defineMachine({
      name: 'Pager',
      lifecycle: 'shared',
      access: () => true,
      events: events({ PAGE: browser() }),
      context: { pages: 0 },
      initial: 'on',
      states: { on: { on: { PAGE: { do: (c) => void c.pages++ } } } },
      selectors: { pages: (c) => c.pages },
    })
    const page = defineFlow({
      from: Alerts,
      event: 'RAISED',
      send: () => to(Pager, { type: 'PAGE' }),
    })
    const { store } = await start([Alerts, Pager], [tells(Alerts), page])
    robots.set('r1', { fault: true })
    await settled()
    assert.equal(
      (store.sharedInstance('Pager')!.proxy as unknown as InstanceOf<typeof Pager>).pages,
      1,
    )
  })

  it('a page is sent the record and the machine that reacted in one message', async () => {
    const { store, alerts } = await start([makeAlerts()])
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

  it('does not send to a session machine: nobody is behind a collection', async () => {
    const Mine = defineMachine({
      name: 'Mine',
      lifecycle: 'session',
      events: events({ ROBOTS_CHANGED: payload<Keys>() }),
      context: { told: 0 },
      initial: 'on',
      states: { on: { on: { ROBOTS_CHANGED: { do: (c) => void c.told++ } } } },
    })
    const sessions = new InMemoryStore()
    const store = new MachineStore([Mine], sessions, {
      flows: [{ name: 'test.mine', flow: tells(Mine) }],
    })
    await store.bootSharedMachines()
    await sessions.set('s1', 'Mine', { value: ['on'], context: { told: 0 } }, { ttlSeconds: 60 })
    robots.set('r1', { fault: true })
    await settled()
    const kept = (await sessions.get('s1', 'Mine')) as { context: { told: number } }
    assert.equal(kept.context.told, 0)
  })

  it('a collection announces one thing, and a flow that names another is refused', () => {
    const Alerts = makeAlerts()
    // @ts-expect-error a collection announces `changed` and nothing else
    const flow = defineFlow({
      from: robots,
      event: 'removed',
      send: () => null,
    })
    assert.throws(
      () =>
        new MachineStore([Alerts], new InMemoryStore(), { flows: [{ name: 'test.bad', flow }] }),
      /flow "test.bad" hears "removed" from the collection "robots", which announces only "changed"/,
    )
  })
})

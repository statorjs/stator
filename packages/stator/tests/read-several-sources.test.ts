// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { type Collection, collection, resetCollections } from '../src/collection/collection.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender, sourceId } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { when } from '../src/template/conditional.ts'
import { classList } from '../src/template/directives/list-attr.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

/**
 * `read([a, b], selector)`: one read of several sources. A record is joined
 * with a visitor's machine at the binding, and the read runs again when either
 * changes, with the record's key still the only part of the collection it
 * listens to.
 */

type Place = { name: string; temp: number }

function makeSettings() {
  return defineMachine({
    name: 'Settings',
    lifecycle: 'session',
    events: events({
      TOGGLE_UNITS: browserAllowed(),
      SET_MIN: browserAllowed(payload<{ min: number }>()),
    }),
    context: { units: 'c' as 'c' | 'f', min: 0 },
    initial: 'idle',
    states: {
      idle: {
        on: {
          TOGGLE_UNITS: {
            do: (c) => {
              c.units = c.units === 'c' ? 'f' : 'c'
            },
          },
          SET_MIN: {
            do: (c, e) => {
              c.min = e.min
            },
          },
        },
      },
    },
    selectors: { units: (c) => c.units, min: (c) => c.min },
  })
}

type Settings = InstanceOf<ReturnType<typeof makeSettings>>
type SettingsEvent = { type: 'TOGGLE_UNITS' } | { type: 'SET_MIN'; min: number }

async function page() {
  const def = makeSettings()
  const store = new MachineStore([def], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([def])
  const settings = runtime.proxyFor('Settings') as Settings
  const state = createRenderState('s1', 'GET /')
  // A commit from another runtime, then the connection's actor rehydrated, as
  // fan-out does it. The proxy the page rendered with is stale afterwards.
  const send = async (event: SettingsEvent) => {
    const worker = new SessionRuntime('s1', store)
    await worker.loadGraph([def])
    await worker.persistTouched(worker.processEvent('Settings', event))
    await runtime.rehydrate('Settings')
    return recompute(state, 'Settings', runtime)
  }
  return { runtime, state, settings, send }
}

const shown = (p: Place | undefined, units: 'c' | 'f') =>
  p ? `${p.name} ${units === 'c' ? p.temp : p.temp * 2 + 30}°${units}` : 'none'
const values = (patches: Patch[]) => patches.map((p) => (p as { value?: unknown }).value)

describe('a read of several sources', () => {
  let places: Collection<Place>
  const key = (k: string) => sourceId({ collection: places, key: k })

  beforeEach(() => {
    resetCollections()
    places = collection<Place>({ name: 'places' })
    places.set('a', { name: 'A', temp: 10 })
    places.set('b', { name: 'B', temp: 20 })
  })

  it('joins a record and a machine, and runs again when either changes', async () => {
    const { runtime, state, settings, send } = await page()
    const out = runInRender(
      state,
      () => html`<p>${read([places.entry('a'), settings], (p, s) => shown(p, s.units))}</p>`,
    )
    assert.match(out.html, />A 10°c</)

    places.set('a', { name: 'A', temp: 11 })
    assert.deepEqual(values(recompute(state, key('a'), runtime)), ['A 11°c'])

    assert.deepEqual(values(await send({ type: 'TOGGLE_UNITS' })), ['A 52°f'])

    places.delete('a')
    assert.deepEqual(values(recompute(state, key('a'), runtime)), ['none'])
  })

  it('listens to its own key and to no other part of the collection', async () => {
    const { runtime, state, settings } = await page()
    runInRender(
      state,
      () => html`<p>${read([places.entry('a'), settings], (p, s) => shown(p, s.units))}</p>`,
    )
    assert.deepEqual([...state.byMachine.keys()].sort(), [key('a'), 'Settings'].sort())
    places.set('b', { name: 'B', temp: 99 })
    assert.deepEqual(recompute(state, key('b'), runtime), [])
    assert.deepEqual(recompute(state, sourceId({ collection: places }), runtime), [])
  })

  it('gives one patch when both sources changed, whichever is recomputed first', async () => {
    const { runtime, state, settings, send } = await page()
    runInRender(
      state,
      () => html`<p>${read([places.entry('a'), settings], (p, s) => shown(p, s.units))}</p>`,
    )
    places.set('a', { name: 'A', temp: 12 })
    assert.deepEqual(values(await send({ type: 'TOGGLE_UNITS' })), ['A 54°f'])
    assert.deepEqual(recompute(state, key('a'), runtime), [])
  })

  it('reads two records together', async () => {
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () =>
        html`<p>${read([places.entry('a'), places.entry('b')], (a, b) => (b?.temp ?? 0) - (a?.temp ?? 0))}</p>`,
    )
    assert.match(out.html, />10</)
    places.set('b', { name: 'B', temp: 25 })
    assert.deepEqual(values(recompute(state, key('b'), runtime)), ['15'])
  })

  it('a list filtered by a machine keeps rows that read their own records', async () => {
    const { runtime, state, settings, send } = await page()
    const out = runInRender(
      state,
      () =>
        html`<ul>${each(
          read([places, settings], (c, s) => c.members.filter((m) => m.value.temp >= s.min)),
          (place) => html`<li>${read(place, (p) => p.name)}</li>`,
        )}</ul>`,
    )
    assert.match(out.html, />A<.*>B</s)

    // The machine changes which rows there are.
    const removed = await send({ type: 'SET_MIN', min: 15 })
    assert.deepEqual(
      removed.map((p) => p.op),
      ['remove'],
    )

    // A record's own field patches its row alone.
    places.set('b', { name: 'Bee', temp: 20 })
    assert.deepEqual(values(recompute(state, key('b'), runtime)), ['Bee'])

    // A record crossing the line joins the list through the whole collection.
    places.set('a', { name: 'A', temp: 30 })
    const added = recompute(state, sourceId({ collection: places }), runtime)
    assert.deepEqual(
      added.map((p) => p.op),
      ['insert'],
    )
  })

  it('drives a branch from either source', async () => {
    const { runtime, state, settings, send } = await page()
    const out = runInRender(
      state,
      () =>
        html`<div>${when(
          read([places.entry('a'), settings], (p, s) => (p?.temp ?? 0) >= s.min),
          () => html`<b>warm</b>`,
        )}</div>`,
    )
    assert.match(out.html, /warm/)
    const off = await send({ type: 'SET_MIN', min: 15 })
    assert.equal(off.length, 1)
    assert.doesNotMatch(String(values(off)[0]), /warm/)
    places.set('a', { name: 'A', temp: 16 })
    assert.match(String(values(recompute(state, key('a'), runtime))[0]), /warm/)
  })

  it('is dropped from every source when its arm goes away', async () => {
    const { state, settings, send } = await page()
    runInRender(
      state,
      () =>
        html`<div>${when(
          read(settings, (s) => s.min === 0),
          () => html`<p>${read([places.entry('a'), settings], (p, s) => shown(p, s.units))}</p>`,
        )}</div>`,
    )
    assert.equal(state.byMachine.has(key('a')), true)
    await send({ type: 'SET_MIN', min: 1 })
    assert.equal(state.byMachine.has(key('a')), false)
    assert.equal(state.sources.has(key('a')), false)
    assert.equal(state.byMachine.get('Settings')?.size, 1)
  })

  it('composes a class from a record and a machine', async () => {
    const { runtime, state, settings, send } = await page()
    runInRender(
      state,
      () =>
        html`<li ${classList([
          'row',
          {
            warm: read([places.entry('a'), settings], (p, s) => (p?.temp ?? 0) >= s.min),
            named: read(places.entry('a'), (p) => p !== undefined),
          },
        ])}>x</li>`,
    )
    const classOf = (patches: Patch[]) =>
      patches.flatMap((p) => (p.op === 'attr' && p.name === 'class' ? [String(p.value)] : []))
    assert.deepEqual(classOf(await send({ type: 'SET_MIN', min: 15 })), ['row named'])
    places.set('a', { name: 'A', temp: 16 })
    assert.deepEqual(classOf(recompute(state, key('a'), runtime)), ['row warm named'])
    places.delete('a')
    assert.deepEqual(classOf(recompute(state, key('a'), runtime)), ['row'])
  })

  it('refuses an empty list and a source it cannot read', async () => {
    const { state } = await page()
    runInRender(state, () => {
      assert.throws(() => read([], () => 1), /at least one source/)
      assert.throws(() => read([places.entry('a'), { units: 'c' }], () => 1), /source 1 is not/)
    })
  })
})

// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  type Collection,
  type CollectionView,
  collection,
  resetCollections,
} from '../src/collection/collection.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender, sourceId } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { when } from '../src/template/conditional.ts'
import { each, itemBind } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

/**
 * `read(collection, selector)`: the collection as a whole. Its status is read
 * this way, and so is a sorted or filtered list, whose rows are still the
 * records' entries.
 */

type Place = { name: string; temp: number; site: string }

async function page() {
  const store = new MachineStore([], new InMemoryStore())
  await store.bootAppMachines()
  const runtime = new SessionRuntime('s1', store)
  const state = createRenderState('s1', 'GET /')
  return { runtime, state }
}

const ops = (patches: Array<{ op: string }>) => patches.map((p) => p.op)

describe('a page reads a collection as a whole', () => {
  let places: Collection<Place>
  let whole: string
  const key = (k: string) => sourceId({ collection: places, key: k })
  const byName = (c: CollectionView<Place>) =>
    [...c.members].sort((a, b) => a.value.name.localeCompare(b.value.name))

  beforeEach(() => {
    resetCollections()
    places = collection<Place>({ name: 'places' })
    whole = sourceId({ collection: places })
  })

  it('ready is read, and tells empty from not loaded', async () => {
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () =>
        html`<p>${read(places, (c) => (c.ready ? `${c.members.length} places` : 'loading'))}</p>`,
    )
    assert.match(out.html, />loading</)
    places.markReady()
    const patches = recompute(state, whole, runtime)
    assert.equal((patches[0] as { value: string }).value, '0 places')
  })

  it('stale is read, and a branch can turn on it', async () => {
    places.set('a', { name: 'A', temp: 1, site: 'x' })
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () =>
        html`<div>${when(
          read(places, (c) => c.stale),
          () => html`<p>out of date</p>`,
        )}</div>`,
    )
    assert.doesNotMatch(out.html, /out of date/)
    places.markStale()
    const patches = recompute(state, whole, runtime)
    assert.match(String((patches[0] as { value: string }).value), /out of date/)
  })

  const sorted = (state: ReturnType<typeof createRenderState>) =>
    runInRender(
      state,
      () =>
        html`<ul>${each(
          read(places, byName),
          () => html`<li>${itemBind((p: Place) => `${p.name} ${p.temp}`)}</li>`,
        )}</ul>`,
    )

  it('a sorted list renders in the selector order, not the order set', async () => {
    places.set('p', { name: 'Paris', temp: 14, site: 'fr' })
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { state } = await page()
    const out = sorted(state)
    assert.ok(out.html.indexOf('London') < out.html.indexOf('Paris'))
  })

  it('a change that leaves the order alone patches one row and walks keys only', async () => {
    places.set('p', { name: 'Paris', temp: 14, site: 'fr' })
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { runtime, state } = await page()
    sorted(state)
    places.set('p', { name: 'Paris', temp: 15, site: 'fr' })

    assert.deepEqual(recompute(state, whole, runtime), [])
    assert.deepEqual(recompute(state, key('l'), runtime), [])
    const patches = recompute(state, key('p'), runtime)
    assert.deepEqual(ops(patches), ['text'])
    assert.equal((patches[0] as { value: string }).value, 'Paris 15')
  })

  it('a change that reorders is a move, and the row keeps its bindings', async () => {
    places.set('p', { name: 'Paris', temp: 14, site: 'fr' })
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { runtime, state } = await page()
    sorted(state)
    places.set('p', { name: 'Aix', temp: 14, site: 'fr' })

    assert.deepEqual(ops(recompute(state, whole, runtime)), ['move'])
    const patches = recompute(state, key('p'), runtime)
    assert.equal((patches[0] as { value: string }).value, 'Aix 14')
  })

  it('a filtered list drops a record that stops matching and takes one that starts', async () => {
    places.set('p', { name: 'Paris', temp: 14, site: 'fr' })
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () =>
        html`<ul>${each(
          read(places, (c) => c.members.filter((m) => m.value.site === 'fr')),
          () => html`<li>${itemBind((p: Place) => p.name)}</li>`,
        )}</ul>`,
    )
    assert.match(out.html, /Paris/)
    assert.doesNotMatch(out.html, /London/)

    places.set('p', { name: 'Paris', temp: 14, site: 'be' })
    assert.deepEqual(ops(recompute(state, whole, runtime)), ['remove'])
    assert.equal(state.byMachine.has(key('p')), false)

    places.set('l', { name: 'London', temp: 11, site: 'fr' })
    const patches = recompute(state, whole, runtime)
    assert.deepEqual(ops(patches), ['insert'])
    assert.match(String((patches[0] as { value: string }).value), /London/)
  })

  it('an empty list fills in when the first record arrives', async () => {
    const { runtime, state } = await page()
    sorted(state)
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    assert.deepEqual(ops(recompute(state, whole, runtime)), ['insert'])
  })

  it("a list of the app's own objects takes a key and is an ordinary list", async () => {
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () =>
        html`<ul>${each(
          read(places, (c) =>
            c.members.map((m) => ({ id: m.key, label: m.value.name.toUpperCase() })),
          ),
          () => html`<li>${itemBind((row: { label: string }) => row.label)}</li>`,
          { key: (row) => row.id },
        )}</ul>`,
    )
    assert.match(out.html, /LONDON/)
    places.set('l', { name: 'Londres', temp: 11, site: 'uk' })
    const patches = recompute(state, whole, runtime)
    assert.equal((patches[0] as { value: string }).value, 'LONDRES')
  })

  it('rows that are not members, with no key, are refused with the two ways out', async () => {
    places.set('l', { name: 'London', temp: 11, site: 'uk' })
    const { state } = await page()
    assert.throws(
      () =>
        runInRender(
          state,
          () =>
            html`<ul>${each(
              read(places, (c) => c.members.map((m) => m.value.name)) as never,
              () => html`<li></li>`,
            )}</ul>`,
        ),
      /not one of its members[\s\S]*pass \{ key \}/,
    )
  })
})

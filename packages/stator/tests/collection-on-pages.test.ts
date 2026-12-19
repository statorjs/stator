// @env happy-dom
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import {
  type Collection,
  collection,
  type Entry,
  resetCollections,
} from '../src/collection/collection.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender, sourceId } from '../src/server/render-context.ts'
import { defineRoute } from '../src/server/routing.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { registerConnection, unregisterConnection } from '../src/server/sse.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { each, itemBind } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { Patch } from '../src/wire/index.ts'

/**
 * A page reading a collection: `read(entry, …)` binds one key, and
 * `each(collection, …)` binds membership and gives each row its entry. A
 * change to one record re-runs the reads on that key and no others.
 */

type Place = { name: string; temp: number }

const flushed = () => new Promise<void>((done) => queueMicrotask(done))

async function page() {
  const store = new MachineStore([], new InMemoryStore())
  await store.bootAppMachines()
  const runtime = new SessionRuntime('s1', store)
  const state = createRenderState('s1', 'GET /')
  return { runtime, state }
}

const key = (c: Collection<Place>, k: string) => sourceId({ collection: c, key: k })
const whole = (c: Collection<Place>) => sourceId({ collection: c })

describe('a page reads a collection', () => {
  let places: Collection<Place>
  beforeEach(() => {
    resetCollections()
    places = collection<Place>({ name: 'places' })
  })

  it('read(entry) renders the record and patches when that key changes', async () => {
    places.set('london', { name: 'London', temp: 11 })
    places.set('paris', { name: 'Paris', temp: 14 })
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () => html`<p>${read(places.entry('london'), (p) => p?.temp)}</p>`,
    )
    assert.match(out.html, />11</)

    places.set('paris', { name: 'Paris', temp: 15 })
    assert.equal(state.byMachine.has(key(places, 'paris')), false)
    assert.deepEqual(recompute(state, key(places, 'london'), runtime), [])

    places.set('london', { name: 'London', temp: 12 })
    const patches = recompute(state, key(places, 'london'), runtime)
    assert.equal(patches.length, 1)
    assert.equal(patches[0]!.op, 'text')
    assert.equal((patches[0] as { value: string }).value, '12')
  })

  it('a key that is not there reads as undefined, and its arrival is a patch', async () => {
    const { runtime, state } = await page()
    const out = runInRender(
      state,
      () => html`<p>${read(places.entry('oslo'), (p) => p?.name ?? 'loading')}</p>`,
    )
    assert.match(out.html, />loading</)
    places.set('oslo', { name: 'Oslo', temp: 2 })
    const patches = recompute(state, key(places, 'oslo'), runtime)
    assert.equal((patches[0] as { value: string }).value, 'Oslo')
  })

  it('a record that is unchanged where the page looks sends nothing', async () => {
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    runInRender(state, () => html`<p>${read(places.entry('london'), (p) => p?.name)}</p>`)
    places.set('london', { name: 'London', temp: 30 })
    assert.deepEqual(recompute(state, key(places, 'london'), runtime), [])
  })

  it('an attribute reads an entry too', async () => {
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    runInRender(state, () => html`<p title="${read(places.entry('london'), (p) => p?.name)}">x</p>`)
    places.set('london', { name: 'Londres', temp: 11 })
    const patches = recompute(state, key(places, 'london'), runtime)
    assert.equal(patches[0]!.op, 'attr')
  })

  const list = (state: ReturnType<typeof createRenderState>) =>
    runInRender(
      state,
      () =>
        html`<ul>${each(
          places,
          // What the compiler lowers `read(place, (p) => p.temp)` to.
          () => html`<li>${itemBind((p: Place) => p.temp)}</li>`,
        )}</ul>`,
    )

  it('each(collection) renders a row per member, in the order first set', async () => {
    places.set('paris', { name: 'Paris', temp: 14 })
    places.set('london', { name: 'London', temp: 11 })
    const { state } = await page()
    const out = list(state)
    assert.ok(out.html.indexOf('>14<') < out.html.indexOf('>11<'))
  })

  it('a change to one record patches that row alone', async () => {
    places.set('paris', { name: 'Paris', temp: 14 })
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    list(state)
    places.set('london', { name: 'London', temp: 12 })

    assert.deepEqual(recompute(state, whole(places), runtime), [])
    assert.deepEqual(recompute(state, key(places, 'paris'), runtime), [])
    const patches = recompute(state, key(places, 'london'), runtime)
    assert.equal(patches.length, 1)
    assert.equal(patches[0]!.op, 'text')
    assert.equal((patches[0] as { value: string }).value, '12')
  })

  it('a new member is one insert, rendered at its current value', async () => {
    places.set('paris', { name: 'Paris', temp: 14 })
    const { runtime, state } = await page()
    list(state)
    places.set('london', { name: 'London', temp: 11 })

    const patches = recompute(state, whole(places), runtime)
    assert.equal(patches.length, 1)
    assert.equal(patches[0]!.op, 'insert')
    assert.equal((patches[0] as { index: number }).index, 1)
    assert.match(String((patches[0] as { value: string }).value), />11</)
    // The row was rendered current, so its own key has nothing more to say.
    assert.deepEqual(recompute(state, key(places, 'london'), runtime), [])
  })

  it('a removed member is one remove, and its bindings are gone', async () => {
    places.set('paris', { name: 'Paris', temp: 14 })
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    list(state)
    places.delete('paris')

    const patches = recompute(state, whole(places), runtime)
    assert.deepEqual(
      patches.map((p) => p.op),
      ['remove'],
    )
    assert.equal(state.byMachine.has(key(places, 'paris')), false)
    assert.equal(state.sources.has(key(places, 'paris')), false)
    assert.deepEqual(recompute(state, key(places, 'paris'), runtime), [])
  })

  it('a row passed to another function reads its own entry', async () => {
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    // Stands in for a component that takes the row as a prop.
    const Row = (place: Entry<Place>) => html`<li>${read(place, (p) => p.name)}</li>`
    const out = runInRender(state, () => html`<ul>${each(places, (place) => Row(place))}</ul>`)
    assert.match(out.html, />London</)
    places.set('london', { name: 'Londres', temp: 11 })
    const patches = recompute(state, key(places, 'london'), runtime)
    assert.equal((patches[0] as { value: string }).value, 'Londres')
  })

  it('a live page is sent the change when the collection flushes', async () => {
    places.set('london', { name: 'London', temp: 11 })
    const { runtime, state } = await page()
    list(state)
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
      places.set('london', { name: 'London', temp: 12 })
      places.set('oslo', { name: 'Oslo', temp: 2 })
      await flushed()
      await new Promise((done) => setTimeout(done, 10))
      assert.equal(sent.length, 1)
      assert.deepEqual(
        sent[0]!.map((p) => p.op),
        ['insert', 'text'],
      )
    } finally {
      unregisterConnection(conn.id)
    }
  })
})

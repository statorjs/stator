import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineMachine, events, type StandardSchemaV1 } from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineRoute } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

/**
 * `load` fills an instance before anything reads it. The framework awaits it
 * between naming a route's machines and rendering, so the render stays
 * synchronous and is never handed an instance that is still empty.
 */

const DocId: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) =>
      typeof raw === 'string' && /^[a-z]+$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'no such doc' }] },
  },
}

const TITLES: Record<string, string> = { alpha: 'Alpha', beta: 'Beta' }

function fixture() {
  const loads: string[] = []
  let release: (() => void) | undefined
  const gate = { hold: false }
  const Docs = defineMachine({
    name: 'Docs',
    lifecycle: 'shared',
    key: DocId,
    access: () => true,
    load: async (key) => {
      loads.push(key)
      if (gate.hold) await new Promise<void>((r) => (release = r))
      else await new Promise((r) => setTimeout(r, 5))
      const title = TITLES[key]
      return title === undefined ? undefined : { state: 'ready', context: { title } }
    },
    events: events({ RENAME: null }),
    context: { title: '' },
    initial: 'empty',
    states: {
      empty: {},
      ready: {
        on: {
          RENAME: (ctx) => {
            ctx.title = `${ctx.title}!`
          },
        },
      },
    },
    selectors: { title: (ctx) => ctx.title },
  })
  const Clock = defineMachine({
    name: 'Clock',
    lifecycle: 'shared',
    access: () => true,
    load: async () => ({ context: { zone: 'UTC' } }),
    events: events({}),
    context: { zone: '' },
    initial: 'on',
    states: { on: {} },
    selectors: { zone: (ctx) => ctx.zone },
  })
  const store = new MachineStore([Docs, Clock], new InMemoryStore())
  wireAppEffects(store)
  const renders: string[] = []
  const page: DiscoveredRoute = {
    urlPath: '/docs/:id',
    paramNames: ['id'],
    filePath: '<test>/docs/:id',
    GET: defineRoute({
      machines: (request) => [Docs.at(request.params.id), Clock],
      render: (_ctx, _request, [doc, clock]) => {
        renders.push('render')
        return html`<!doctype html><html><body><h1>${read(doc, (d: any) => d.title)}</h1><p>${read(clock, (c: any) => c.zone)}</p></body></html>`
      },
    }),
  }
  const pair: DiscoveredRoute = {
    urlPath: '/pair/:a/:b',
    paramNames: ['a', 'b'],
    filePath: '<test>/pair',
    GET: defineRoute({
      machines: (request) => [Docs.at(request.params.a), Docs.at(request.params.b)],
      render: (_ctx, _request, [a, b]) =>
        html`<!doctype html><html><body><p>${read(a, (d: any) => d.title)}+${read(b, (d: any) => d.title)}</p></body></html>`,
    }),
  }
  return { Docs, store, loads, renders, gate, page, pair, letGo: () => release?.() }
}

async function appOf(f: ReturnType<typeof fixture>) {
  await f.store.bootSharedMachines()
  return buildHonoApp({
    routes: sortRoutes([f.page, f.pair]),
    store: f.store,
    secret: appSecret(undefined),
  })
}

const text = async (res: Response) => (await res.text()).replace(/<span[^>]*>|<\/span>/g, '')

describe('a machine with load', () => {
  it('is loaded before the page that names it renders, so the first reader sees it full', async () => {
    const f = fixture()
    const app = await appOf(f)
    const res = await app.fetch(new Request('http://localhost/docs/alpha'))
    assert.equal(res.status, 200)
    assert.match(await text(res), /<h1>Alpha<\/h1>/)
    assert.deepStrictEqual(f.loads, ['alpha'])
    assert.deepStrictEqual(f.renders, ['render'], 'rendered once, after the load')
  })

  it('is loaded once: a second reader finds it held', async () => {
    const f = fixture()
    const app = await appOf(f)
    await app.fetch(new Request('http://localhost/docs/alpha'))
    await app.fetch(new Request('http://localhost/docs/alpha'))
    assert.deepStrictEqual(f.loads, ['alpha'])
  })

  it('is not found, and renders nothing, when load says the key names nothing', async () => {
    const f = fixture()
    const app = await appOf(f)
    const res = await app.fetch(new Request('http://localhost/docs/omega'))
    assert.equal(res.status, 404)
    assert.deepStrictEqual(f.renders, [])
    assert.equal(f.store.sharedInstance('Docs["omega"]'), undefined, 'nothing is held')
    // And it is asked again: a missing key is not remembered.
    await app.fetch(new Request('http://localhost/docs/omega'))
    assert.deepStrictEqual(f.loads, ['omega', 'omega'])
  })

  it('loads every instance a route names at once, and not one after another', async () => {
    const f = fixture()
    const app = await appOf(f)
    f.gate.hold = true
    const pending = app.fetch(new Request('http://localhost/pair/alpha/beta'))
    await new Promise((r) => setTimeout(r, 20))
    // Both loads have started, though neither has finished.
    assert.deepStrictEqual(f.loads, ['alpha', 'beta'])
    f.gate.hold = false
    // Each load is waiting on its own release: let them go in turn.
    f.letGo()
    await new Promise((r) => setTimeout(r, 5))
    f.letGo()
    const res = await Promise.race([
      pending,
      new Promise<null>((r) => setTimeout(() => r(null), 500)),
    ])
    if (res) assert.match(await text(res), /Alpha\+Beta|Beta\+Alpha/)
  })

  it('is awaited once by two requests that reach one instance together', async () => {
    const f = fixture()
    const app = await appOf(f)
    const [a, b] = await Promise.all([
      app.fetch(new Request('http://localhost/docs/beta')),
      app.fetch(new Request('http://localhost/docs/beta')),
    ])
    assert.match(await text(a), /Beta/)
    assert.match(await text(b), /Beta/)
    assert.deepStrictEqual(f.loads, ['beta'])
  })

  it('is loaded for server code that sends to it, and refused for a key that names nothing', async () => {
    const f = fixture()
    await appOf(f)
    assert.deepStrictEqual(await dispatchShared(f.store, f.Docs.at('alpha'), { type: 'RENAME' }), {
      committed: true,
    })
    assert.equal(
      (f.store.sharedInstance('Docs["alpha"]')!.actor.getSnapshot().context as { title: string })
        .title,
      'Alpha!',
    )
    assert.deepStrictEqual(await dispatchShared(f.store, f.Docs.at('omega'), { type: 'RENAME' }), {
      committed: false,
      refusal: { code: 'invalid', source: 'schema', message: 'key: names no instance' },
    })
  })

  it('loads a machine with one instance when the app starts', async () => {
    const f = fixture()
    const app = await appOf(f)
    assert.equal(
      (f.store.sharedInstance('Clock')!.actor.getSnapshot().context as { zone: string }).zone,
      'UTC',
    )
    assert.match(await text(await app.fetch(new Request('http://localhost/docs/alpha'))), /UTC/)
  })
})

describe('declaring load', () => {
  const base = { events: events({}), context: {}, initial: 'a', states: { a: {} } }

  it('is refused on a session machine', () => {
    assert.throws(
      () =>
        defineMachine({
          ...base,
          name: 'Mine',
          lifecycle: 'session',
          load: async () => ({}),
        } as never),
      /declares load but is session-lifecycle/,
    )
  })

  it('is required of a machine with a key that anyone may reach', () => {
    assert.throws(
      () =>
        defineMachine({
          ...base,
          name: 'Open',
          lifecycle: 'shared',
          key: DocId,
          access: () => true,
        } as never),
      /anyone could bring an instance into being for any key they make up\. Give it a load/,
    )
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { LoadTimedOut, MachineStore } from '../src/server/machine-store.ts'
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
  const releases: Array<() => void> = []
  const gate = { hold: false }
  const Docs = defineMachine({
    name: 'Docs',
    lifecycle: 'shared',
    key: DocId,
    access: () => true,
    load: async (key) => {
      loads.push(key)
      if (gate.hold) await new Promise<void>((r) => releases.push(r))
      else await new Promise((r) => setTimeout(r, 5))
      const title = TITLES[key]
      return title === undefined ? undefined : { state: 'ready', context: { title } }
    },
    events: events({ RENAME: browserAllowed() }),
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
  return {
    Docs,
    store,
    loads,
    renders,
    gate,
    page,
    pair,
    letGo: () => {
      for (const release of releases.splice(0)) release()
    },
  }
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
    f.letGo()
    assert.match(await text(await pending), /Alpha\+Beta/)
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

  it('is required of a machine with a key when nothing else says which keys exist', () => {
    const keyed = (access: (...args: never[]) => boolean) =>
      defineMachine({ ...base, name: 'Open', lifecycle: 'shared', key: DocId, access } as never)

    // A rule that takes nothing, and one that takes the claims and not the key.
    assert.throws(
      () => keyed(() => true),
      /has a key, and nothing says which keys a visitor may reach\. Its access rule takes no claims/,
    )
    assert.throws(
      () => keyed((claims: unknown) => claims !== undefined),
      /Its access rule takes the claims and not the key, so anyone it lets in could bring an instance into being for any key they make up\. Give it a load/,
    )
    // A rule that is given the key says which keys this visitor may reach.
    assert.doesNotThrow(() =>
      keyed((claims: { org?: string } | undefined, key: string) => claims?.org === key),
    )
  })
})

describe('a load that takes too long', () => {
  function slow() {
    const calls: string[] = []
    const aborted: string[] = []
    const stuck = { on: true }
    const Slow = defineMachine({
      name: 'Slow',
      lifecycle: 'shared',
      key: DocId,
      access: () => true,
      loadTimeout: 20,
      load: async (key, { signal }) => {
        calls.push(key)
        signal.addEventListener('abort', () => aborted.push(key))
        if (stuck.on) await new Promise(() => {})
        return { context: { title: key } }
      },
      events: events({}),
      context: { title: '' },
      initial: 'on',
      states: { on: {} },
      selectors: { title: (ctx) => ctx.title },
    })
    const store = new MachineStore([Slow], new InMemoryStore())
    wireAppEffects(store)
    const renders: string[] = []
    const page: DiscoveredRoute = {
      urlPath: '/slow/:id',
      paramNames: ['id'],
      filePath: '<test>/slow/:id',
      GET: defineRoute({
        machines: (request) => [Slow.at(request.params.id)],
        render: (_ctx, _request, [doc]) => {
          renders.push('render')
          return html`<!doctype html><html><body><h1>${read(doc, (d: any) => d.title)}</h1></body></html>`
        },
      }),
    }
    const app = () =>
      buildHonoApp({ routes: sortRoutes([page]), store, secret: appSecret(undefined) })
    return { Slow, store, calls, aborted, stuck, renders, app }
  }

  it('fails the page as a 500 without rendering it, and aborts the signal load was handed', async () => {
    const f = slow()
    const app = await f.app()
    const res = await app.fetch(new Request('http://localhost/slow/alpha'))
    assert.equal(res.status, 500)
    assert.deepEqual(f.renders, [])
    assert.deepEqual(f.aborted, ['alpha'])
  })

  it('fails every request that waited for it, and the next one asks again', async () => {
    const f = slow()
    const app = await f.app()
    const [a, b] = await Promise.all([
      app.fetch(new Request('http://localhost/slow/alpha')),
      app.fetch(new Request('http://localhost/slow/alpha')),
    ])
    assert.equal(a.status, 500)
    assert.equal(b.status, 500)
    assert.deepEqual(f.calls, ['alpha'])
    f.stuck.on = false
    const res = await app.fetch(new Request('http://localhost/slow/alpha'))
    assert.equal(res.status, 200)
    assert.match(await text(res), /<h1>alpha<\/h1>/)
    assert.deepEqual(f.calls, ['alpha', 'alpha'])
  })

  it('throws out of a dispatch from server code', async () => {
    const f = slow()
    await assert.rejects(
      dispatchShared(f.store, f.Slow.at('alpha'), { type: 'NOPE' } as never),
      (error: unknown) => error instanceof LoadTimedOut && error.instance === 'Slow["alpha"]',
    )
  })

  it('throws away an answer that comes after the time is up', async () => {
    let answer: (() => void) | undefined
    const Late = defineMachine({
      name: 'Late',
      lifecycle: 'shared',
      key: DocId,
      access: () => true,
      loadTimeout: 20,
      load: async (key) => {
        await new Promise<void>((r) => (answer = r))
        return { context: { title: key } }
      },
      events: events({}),
      context: { title: '' },
      initial: 'on',
      states: { on: {} },
    })
    const store = new MachineStore([Late], new InMemoryStore())
    await assert.rejects(store.reachLoaded(Late, 'alpha'), LoadTimedOut)
    answer?.()
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(store.sharedInstance('Late["alpha"]'), undefined)
  })

  it('stops the start of the app for a machine with one instance, naming it', async () => {
    const Stuck = defineMachine({
      name: 'Stuck',
      lifecycle: 'shared',
      access: () => true,
      loadTimeout: 20,
      load: () => new Promise<undefined>(() => {}),
      events: events({}),
      context: {},
      initial: 'on',
      states: { on: {} },
    })
    const store = new MachineStore([Stuck], new InMemoryStore())
    await assert.rejects(
      store.bootSharedMachines(),
      /the load for Stuck did not answer within 20ms/,
    )
  })

  it('is a definition error without a load, or when it is not a time', () => {
    const base = {
      name: 'Bad',
      lifecycle: 'shared' as const,
      access: () => true,
      events: events({}),
      context: {},
      initial: 'on' as const,
      states: { on: {} },
    }
    assert.throws(() => defineMachine({ ...base, loadTimeout: 50 }), /has no load to time/)
    assert.throws(
      () => defineMachine({ ...base, load: () => ({}), loadTimeout: 0 }),
      /not a number of milliseconds above zero/,
    )
  })
})

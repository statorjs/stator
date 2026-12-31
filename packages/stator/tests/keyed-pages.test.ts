import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
  serverOnly,
} from '../src/engine/index.ts'
import { wireAppEffects } from '../src/server/effects.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineApiRoute, defineDataRoute, defineRoute } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { dispatchShared } from '../src/server/shared-dispatch.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import { sidCookie } from './helpers/session-cookie.ts'

/**
 * A page names one instance of a machine with a key, `Machine.at(key)`, as it
 * renders. Its `access` rule is asked with the key, its events go to that
 * instance, and its patches come from that instance alone.
 */

const OrgId: StandardSchemaV1<string, string> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (raw) =>
      typeof raw === 'string' && /^[a-z]+$/.test(raw)
        ? { value: raw }
        : { issues: [{ message: 'no such org' }] },
  },
}

type Claims = { org: string } | undefined

const Orders = defineMachine({
  name: 'Orders',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: Claims, key: string) => claims?.org === key,
  events: events({ ADD: browserAllowed(), RESET: serverOnly<Record<never, never>>() }),
  context: { count: 0 },
  initial: 'open',
  states: {
    open: {
      on: {
        ADD: (ctx) => {
          ctx.count += 1
        },
        RESET: (ctx) => {
          ctx.count = 0
        },
      },
    },
  },
  selectors: { count: (ctx) => ctx.count },
})

const route = (urlPath: string, paramNames: string[], rest: Partial<DiscoveredRoute>) =>
  ({ urlPath, paramNames, filePath: `<test>${urlPath}`, ...rest }) as DiscoveredRoute

const page = route('/orgs/:org', ['org'], {
  GET: defineRoute({
    machines: (request) => [Orders.at(request.params.org)],
    live: true,
    render: (ctx: any, request: any, [orders]) => {
      if (!request.canReach(orders)) {
        ctx.response.status = 403
        return html`<!doctype html><html><head><title>t</title></head><body><p id="no">not yours</p></body></html>`
      }
      return html`<!doctype html><html><head><title>t</title></head><body><p id="n">${read(orders, (o: any) => o.count)}</p></body></html>`
    },
  }),
})

/** The visitor's own organisation, taken from their claims. */
const mine = route('/mine', [], {
  GET: defineRoute({
    machines: (request) => [Orders.at(request.claims<{ org: string }>()?.org)],
    render: (ctx: any, request: any, [orders]) => {
      if (!request.canReach(orders)) {
        ctx.response.status = 403
        return html`<!doctype html><html><body><p id="no">not yours</p></body></html>`
      }
      return html`<!doctype html><html><body><p id="n">${read(orders, (o: any) => o.count)}</p></body></html>`
    },
  }),
})

/** A page that reads without asking. */
const careless = route('/raw/:org', ['org'], {
  GET: defineRoute({
    machines: (request) => [Orders.at(request.params.org)],
    render: (_ctx: any, _request: any, [orders]) => {
      return html`<!doctype html><html><body><p id="n">${read(orders, (o: any) => o.count)}</p></body></html>`
    },
  }),
})

const login = route('/login', [], {
  POST: defineApiRoute({
    machines: [],
    handler: async (request, { setClaims, rotateSession }) => {
      setClaims({ org: String((await request.formData()).get('org')) })
      rotateSession()
      return { directives: [] }
    },
  }),
})

const add = route('/add/:org', ['org'], {
  POST: defineApiRoute({
    machines: [],
    handler: async (request, { dispatch }) =>
      Response.json(await dispatch(Orders.at(request.params.org ?? ''), { type: 'ADD' })),
  }),
})

const count = route('/count/:org', ['org'], {
  GET: defineDataRoute({
    machines: [],
    handler: () => new Response('unused'),
  }),
})

let app: Awaited<ReturnType<typeof buildHonoApp>>
let store: MachineStore
let acme: string
let globex: string

async function signIn(org: string): Promise<string> {
  const res = await app.fetch(
    new Request('http://localhost/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' },
      body: new URLSearchParams({ org }),
    }),
  )
  const sid = res.headers
    .getSetCookie()
    .map((c) => /stator_sid=([^;]+)/.exec(c)?.[1])
    .filter(Boolean)
    .at(-1)
  return sidCookie(sid)
}

before(async () => {
  store = new MachineStore([Orders], new InMemoryStore())
  wireAppEffects(store)
  await store.bootSharedMachines()
  app = await buildHonoApp({
    routes: sortRoutes([page, mine, careless, login, add, count]),
    store,
    secret: appSecret(undefined),
    eventGate: 'off',
    buildId: 'B1',
  })
  acme = await signIn('acme')
  globex = await signIn('globex')
})

const get = (path: string, cookie?: string) =>
  app.fetch(new Request(`http://localhost${path}`, { headers: cookie ? { Cookie: cookie } : {} }))

const send = (path: string, machine: string, cookie?: string, type = 'ADD') =>
  app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': `GET ${path}`,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({ machine, event: { type } }),
    }),
  )

const post = (path: string, cookie?: string) =>
  app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { Origin: 'http://localhost', ...(cookie ? { Cookie: cookie } : {}) },
    }),
  )

/** Frames of a live connection, read until `until` says enough. */
async function frames(
  path: string,
  cookie: string,
  during: () => Promise<unknown>,
  wanted: number,
): Promise<Record<string, unknown>[]> {
  const abort = new AbortController()
  const res = await app.fetch(
    new Request(
      `http://localhost/__sse?route=${encodeURIComponent(`GET ${path}`)}&client=c1&build=B1`,
      { headers: { Cookie: cookie }, signal: abort.signal },
    ),
  )
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const seen: Record<string, unknown>[] = []
  let acted = false
  const deadline = Date.now() + 1500
  try {
    while (Date.now() < deadline && seen.length < wanted) {
      const next = await Promise.race([
        reader.read(),
        new Promise<null>((r) => setTimeout(() => r(null), 150)),
      ])
      if (next && !next.done) buffer += decoder.decode(next.value, { stream: true })
      seen.length = 0
      for (const m of buffer.matchAll(/data: (\{.*\})\n/g)) seen.push(JSON.parse(m[1]!))
      if (!acted && seen.length >= 1) {
        acted = true
        await during()
      }
      if (next === null && acted && seen.length >= wanted) break
      if (next?.done) break
    }
  } finally {
    abort.abort()
    reader.cancel().catch(() => {})
  }
  return seen
}

const shown = (text: string) => /id="n"[^>]*>(?:<span[^>]*>)?([^<]*)</.exec(text)?.[1]
const countOf = (org: string) =>
  (store.sharedInstance(`Orders["${org}"]`)?.actor.getSnapshot().context as { count: number })
    ?.count

describe('a page that names an instance', () => {
  it('shows the instance for its key to a visitor who may reach it', async () => {
    const res = await get('/orgs/acme', acme)
    assert.equal(res.status, 200)
    assert.equal(shown(await res.text()), '0')
    assert.doesNotMatch(res.headers.get('cache-control') ?? '', /public/)
  })

  it('asks access with the key: another org’s page is not this visitor’s', async () => {
    const res = await get('/orgs/globex', acme)
    assert.equal(res.status, 403)
    assert.match(await res.text(), /not yours/)
    assert.equal((await get('/orgs/acme')).status, 403)
  })

  it('starts no instance for a visitor who may not reach it', async () => {
    await get('/orgs/initech', acme)
    assert.equal(store.sharedInstance('Orders["initech"]'), undefined)
  })

  it('names nothing when there is no key to give, and the page decides', async () => {
    // A visitor with no claims has no organisation: the page asks, is told
    // no, and answers as it does for anyone who may not reach the instance.
    const res = await get('/mine')
    assert.equal(res.status, 403)
    assert.match(await res.text(), /not yours/)
    assert.equal(shown(await (await get('/mine', acme)).text()) !== undefined, true)
  })

  it('is not found for a key that does not fit', async () => {
    assert.equal((await get('/orgs/Not-An-Org', acme)).status, 404)
  })

  it('answers 403 when it reads an instance it did not ask about', async () => {
    assert.equal((await get('/raw/globex', acme)).status, 403)
    assert.equal((await get('/raw/acme', acme)).status, 200)
  })
})

describe('an event for an instance', () => {
  it('goes to the instance the page named, and answers with its change', async () => {
    const before = countOf('acme')
    const res = await send('/orgs/acme', 'Orders["acme"]', acme)
    assert.equal(res.status, 200)
    const body = (await res.json()) as { committed: boolean; patches: unknown[] }
    assert.equal(body.committed, true)
    assert.equal(body.patches.length, 1)
    assert.equal(countOf('acme'), before + 1)
  })

  it('is refused for an instance the page did not name', async () => {
    await get('/orgs/globex', globex)
    const before = countOf('globex')
    // acme's page, asked to send to globex's instance.
    const res = await send('/orgs/acme', 'Orders["globex"]', acme)
    assert.equal(res.status, 403)
    assert.equal(countOf('globex'), before)
  })

  it('is refused from a page whose visitor may not reach the instance', async () => {
    const before = countOf('acme')
    const res = await send('/orgs/acme', 'Orders["acme"]', globex)
    assert.equal(res.status, 403)
    assert.equal(countOf('acme'), before)
  })

  it('is refused for the machine named without a key, and for a key that is no key', async () => {
    assert.equal((await send('/orgs/acme', 'Orders', acme)).status, 403)
    assert.equal((await send('/orgs/acme', 'Orders[{"a":1}]', acme)).status, 403)
    assert.equal((await send('/orgs/acme', 'Orders[', acme)).status, 403)
  })

  describe('from an island, which names the instance by its key', () => {
    const dispatched = (path: string, key: unknown, cookie?: string, machine = 'Orders') =>
      app.fetch(
        new Request('http://localhost/__events', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Stator-Route': `GET ${path}`,
            ...(cookie ? { Cookie: cookie } : {}),
          },
          body: JSON.stringify({ machine, key, event: { type: 'ADD' } }),
        }),
      )

    it('goes to the instance of that key when the page named it', async () => {
      const before = countOf('acme')
      const res = await dispatched('/orgs/acme', 'acme', acme)
      assert.equal(res.status, 200)
      assert.equal(((await res.json()) as { committed: boolean }).committed, true)
      assert.equal(countOf('acme'), before + 1)
    })

    it('is refused for a key the page did not name, a key that does not fit and a visitor who may not reach it', async () => {
      await get('/orgs/globex', globex)
      const before = [countOf('acme'), countOf('globex')]
      assert.equal((await dispatched('/orgs/acme', 'globex', acme)).status, 403)
      assert.equal((await dispatched('/orgs/acme', 'Not An Org', acme)).status, 403)
      assert.equal((await dispatched('/orgs/acme', { a: 1 }, acme)).status, 403)
      assert.equal((await dispatched('/orgs/acme', 'acme', globex)).status, 403)
      assert.deepEqual([countOf('acme'), countOf('globex')], before)
    })
  })

  it('still refuses an event only server code sends', async () => {
    const res = await send('/orgs/acme', 'Orders["acme"]', acme, 'RESET')
    assert.equal(res.status, 403)
  })
})

describe('a live page of an instance', () => {
  it('is patched when its instance changes, and not when another does', async () => {
    await get('/orgs/globex', globex)
    const seen = await frames(
      '/orgs/acme',
      acme,
      async () => {
        await dispatchShared(store, Orders.at('globex'), { type: 'ADD' })
        await dispatchShared(store, Orders.at('acme'), { type: 'ADD' })
      },
      2,
    )
    const patched = seen.filter((f) => Array.isArray(f.patches) && f.patches.length > 0)
    // The connection's first frame, then acme's change. Nothing for globex's.
    assert.equal(patched.length, 2, JSON.stringify(seen))
    const last = patched.at(-1)!.patches as { value: string }[]
    assert.equal(last[0]!.value, String(countOf('acme')))
  })
})

describe('naming an instance', () => {
  it('is a function of the request, and a list cannot hold one', () => {
    assert.throws(
      () => defineRoute({ machines: [Orders.at('acme')] as never, render: () => undefined }),
      /An instance is named for a\s+request, so the machines are a function of it/,
    )
  })

  it('names the machine’s instance before the render runs', async () => {
    const order: string[] = []
    const watched = route('/watched/:org', ['org'], {
      GET: defineRoute({
        machines: (request) => {
          order.push('machines')
          return [Orders.at(request.params.org)]
        },
        render: (_ctx: any, request: any, [orders]) => {
          order.push('render')
          return html`<!doctype html><html><body>${request.canReach(orders) ? 'yes' : 'no'}</body></html>`
        },
      }),
    })
    const one = await buildHonoApp({
      routes: sortRoutes([watched]),
      store,
      secret: appSecret(undefined),
    })
    const res = await one.fetch(
      new Request('http://localhost/watched/acme', { headers: { Cookie: acme } }),
    )
    assert.match(await res.text(), /yes/)
    assert.deepStrictEqual(order, ['machines', 'render'], 'named once, and before the render')
  })

  it('does not run the render for a key that names no instance', async () => {
    let rendered = false
    const strict = route('/strict/:org', ['org'], {
      GET: defineRoute({
        machines: (request) => [Orders.at(request.params.org)],
        render: () => {
          rendered = true
          return html`<p>never</p>`
        },
      }),
    })
    const one = await buildHonoApp({
      routes: sortRoutes([strict]),
      store,
      secret: appSecret(undefined),
    })
    const res = await one.fetch(
      new Request('http://localhost/strict/NOPE', { headers: { Cookie: acme } }),
    )
    assert.equal(res.status, 404)
    assert.equal(rendered, false)
  })
})

describe('a route that sends to an instance', () => {
  it('sends for the person, who must be able to reach it', async () => {
    const before = countOf('acme')
    assert.deepStrictEqual(await (await post('/add/acme', acme)).json(), { committed: true })
    assert.equal(countOf('acme'), before + 1)
    assert.equal((await post('/add/acme', globex)).status, 403)
    assert.equal(countOf('acme'), before + 1)
  })

  it('answers a refusal for a key that does not fit', async () => {
    const res = await post('/add/NOPE', acme)
    assert.deepStrictEqual(await res.json(), {
      committed: false,
      refusal: { code: 'invalid', source: 'schema', message: 'key: no such org' },
    })
  })
})

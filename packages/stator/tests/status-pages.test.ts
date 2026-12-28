import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineMachine, events } from '../src/server/define-machine.ts'
import { buildHonoApp } from '../src/server/http.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, filePathToRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineRoute } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'

/**
 * A file named for a status from 400 to 599 is the app's page for it: a page
 * that answers with that status is shown the nearest one above its path.
 */

const Staff = defineMachine({
  name: 'StaffMachine',
  lifecycle: 'shared',
  access: (claims: { role: string } | undefined) => claims?.role === 'staff',
  events: events({}),
  context: { notes: 3 },
  initial: 'idle',
  states: { idle: {} },
  selectors: { notes: (ctx) => ctx.notes },
})

async function appWith(routes: DiscoveredRoute[]) {
  const store = new MachineStore([Staff], new InMemoryStore())
  await store.bootSharedMachines()
  return buildHonoApp({ routes: sortRoutes(routes), store, secret: appSecret(undefined) })
}

const body = (text: string) => html`<!doctype html><html><body>${text}</body></html>`

/** A page at `urlPath` that answers with `status`, or 200 with none. */
const page = (urlPath: string, text: string, status?: number): DiscoveredRoute => ({
  urlPath,
  paramNames: [],
  filePath: `<test>${urlPath}`,
  GET: defineRoute({
    machines: [],
    render: (ctx: any) => {
      if (status) ctx.response.status = status
      return body(text)
    },
  }),
})

/** The route a file under `routes/` named `file` becomes, rendering `text`. */
const statusFile = (file: string, text: string): DiscoveredRoute => {
  const { urlPath, paramNames, statusPage } = filePathToRoute('/app/routes', `/app/routes/${file}`)
  return {
    urlPath,
    paramNames,
    filePath: `<test>${file}`,
    statusPage,
    GET: defineRoute({ machines: [], render: () => body(text) }),
  }
}

const get = async (app: Awaited<ReturnType<typeof appWith>>, path: string) => {
  const res = await app.fetch(new Request(`http://localhost${path}`))
  return { status: res.status, text: await res.text() }
}

describe('a file named for a status', () => {
  it('is the page for that status and for no path', () => {
    const route = filePathToRoute('/app/routes', '/app/routes/admin/403.stator')
    assert.equal(route.statusPage, 403)
    assert.equal(route.isNotFoundFallback, false)
    assert.equal(filePathToRoute('/app/routes', '/app/routes/404.stator').statusPage, 404)
    assert.equal(filePathToRoute('/app/routes', '/app/routes/200.stator').statusPage, undefined)
    assert.equal(filePathToRoute('/app/routes', '/app/routes/1984.stator').statusPage, undefined)
  })

  it('is shown when a page answers with its status, under that status', async () => {
    const app = await appWith([page('/vault', 'own body', 403), statusFile('403.ts', 'no entry')])
    const res = await get(app, '/vault')
    assert.equal(res.status, 403)
    assert.match(res.text, /no entry/)
    assert.doesNotMatch(res.text, /own body/)
  })

  it('leaves a page its own response when the app has no page for the status', async () => {
    const app = await appWith([page('/gone', 'own body', 410), statusFile('403.ts', 'no entry')])
    const res = await get(app, '/gone')
    assert.equal(res.status, 410)
    assert.match(res.text, /own body/)
  })

  it('answers no request by its path', async () => {
    const app = await appWith([page('/', 'home'), statusFile('403.ts', 'no entry')])
    assert.equal((await get(app, '/403')).status, 404)
    assert.equal((await get(app, '/anything/else')).status, 404)
  })

  it('covers the paths under its directory, and the nearest one wins', async () => {
    const app = await appWith([
      page('/admin/users', 'own', 403),
      page('/shop/cart', 'own', 403),
      statusFile('403.ts', 'site-wide'),
      statusFile('admin/403.ts', 'admin only'),
    ])
    assert.match((await get(app, '/admin/users')).text, /admin only/)
    assert.match((await get(app, '/shop/cart')).text, /site-wide/)
  })

  it('works for a 5xx a page answers with', async () => {
    const app = await appWith([page('/busy', 'own', 503), statusFile('503.ts', 'back soon')])
    const res = await get(app, '/busy')
    assert.equal(res.status, 503)
    assert.match(res.text, /back soon/)
  })

  it('leaves a page that answers 200 alone', async () => {
    const app = await appWith([page('/', 'home'), statusFile('403.ts', 'no entry')])
    assert.match((await get(app, '/')).text, /home/)
  })

  it('may send the visitor elsewhere', async () => {
    const signIn: DiscoveredRoute = {
      ...statusFile('403.ts', ''),
      GET: defineRoute({
        machines: [],
        render: (ctx: any) => ctx.response.redirect('/login', 303),
      }),
    }
    const app = await appWith([page('/vault', 'own', 403), signIn])
    const res = await app.fetch(new Request('http://localhost/vault'))
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/login')
  })
})

describe('a page that reads a machine its visitor may not reach', () => {
  const vault: DiscoveredRoute = {
    urlPath: '/vault',
    paramNames: [],
    filePath: '<test>/vault',
    GET: defineRoute({
      machines: [Staff],
      render: ({ StaffMachine: staff }: any) =>
        html`<!doctype html><html><body>${read(staff, (s: any) => String(s.notes))}</body></html>`,
    }),
  }

  it('is shown the 403 page', async () => {
    const app = await appWith([vault, statusFile('403.ts', 'no entry')])
    const res = await get(app, '/vault')
    assert.equal(res.status, 403)
    assert.match(res.text, /no entry/)
  })

  it('answers a plain 403 when the app has none', async () => {
    const app = await appWith([vault])
    const res = await get(app, '/vault')
    assert.equal(res.status, 403)
    assert.equal(res.text, 'Forbidden')
  })
})

describe('a page that throws', () => {
  const broken: DiscoveredRoute = {
    urlPath: '/broken',
    paramNames: [],
    filePath: '<test>/broken',
    GET: defineRoute({
      machines: [],
      render: () => {
        throw new Error('the ledger is unreadable')
      },
    }),
  }
  const errorPage = (render: (request: any) => unknown): DiscoveredRoute => ({
    ...statusFile('500.ts', ''),
    GET: defineRoute({
      machines: [],
      render: (_ctx: any, request: any) => render(request) as never,
    }),
  })

  it('is shown the 500 page, which is handed what was thrown', async () => {
    const app = await appWith([
      broken,
      errorPage((request) => body(`failed: ${(request.error as Error).message}`)),
    ])
    const res = await get(app, '/broken')
    assert.equal(res.status, 500)
    assert.match(res.text, /failed: the ledger is unreadable/)
  })

  it('answers as it did before when the app has no 500 page', async () => {
    const app = await appWith([broken, statusFile('403.ts', 'no entry')])
    const res = await get(app, '/broken')
    assert.equal(res.status, 500)
    assert.equal(res.text, 'Internal Server Error')
  })

  it('answers as it did before when the 500 page throws too', async () => {
    const app = await appWith([
      broken,
      errorPage(() => {
        throw new Error('and so is this')
      }),
    ])
    const res = await get(app, '/broken')
    assert.equal(res.status, 500)
    assert.equal(res.text, 'Internal Server Error')
  })

  it('hands no error to a 500 page shown for a status a page set', async () => {
    const app = await appWith([
      page('/down', 'own', 500),
      errorPage((request) => body(`error: ${'error' in request}`)),
    ])
    const res = await get(app, '/down')
    assert.equal(res.status, 500)
    assert.match(res.text, /error: false/)
  })
})

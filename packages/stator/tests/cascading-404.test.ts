import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildHonoApp } from '../src/server/http.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { type DiscoveredRoute, sortRoutes } from '../src/server/route-discovery.ts'
import { defineDataRoute, defineRoute, type RouteResponseContext } from '../src/server/routing.ts'
import { appSecret } from '../src/server/secret.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html } from '../src/template/html.ts'
import { safeLocalPath } from '../src/wire/safe-url.ts'

/**
 * A GET route's own 404 no longer permanently claims the path — the next-
 * most-specific matching route gets a turn, cascading down the same
 * priority order route discovery already sorts by (`matchAllPaths`/
 * `matchers`, http.ts). Built directly against `buildHonoApp` with
 * hand-constructed `DiscoveredRoute`s rather than real route FILES: file-
 * based discovery for a `[param]`/`[...rest]` filename requires a dynamic
 * `import()` of a bracket-containing path, which the in-process `createApp`
 * loader can't do when run through Vitest's own transform pipeline (a
 * pre-existing gap unrelated to this feature — the framework's own real
 * bracket-route fixtures are only ever exercised via a spawned subprocess,
 * see dev-native.test.ts). `buildHonoApp` takes `routes: DiscoveredRoute[]`
 * directly and preserves that array's order as match priority with no
 * re-sorting, so this tests the exact dispatch-loop/cascading logic without
 * needing real files at all — a more precise unit boundary for this feature
 * than an integration test would be anyway.
 *
 * Covers both GET code paths that converge on the same dispatch loop: data
 * routes (a raw Response, e.g. routes/media/[...path].ts's real shape) and
 * page routes (ctx.response.status, the .stator-equivalent — the exact case
 * that exposed the status-clobbering bug the isolation fix closes).
 *
 * Routes are run through the real `sortRoutes` before reaching
 * `buildHonoApp` (which itself preserves whatever order it's given, no
 * re-sorting) — real `discoverRoutes` does the same, so this exercises the
 * actual priority `matchAllPaths` will see, not just "however I happened to
 * list them here."
 */
async function appWithRoutes(routes: DiscoveredRoute[]) {
  const store = new MachineStore([], new InMemoryStore())
  const hono = await buildHonoApp({
    routes: sortRoutes(routes),
    store,
    secret: appSecret(undefined),
  })
  return hono
}

function dataRoute(
  urlPath: string,
  paramNames: string[],
  get: DiscoveredRoute['GET'],
  isNotFoundFallback?: boolean,
): DiscoveredRoute {
  return { urlPath, paramNames, filePath: `<test>${urlPath}`, GET: get, isNotFoundFallback }
}

const pageRoute = dataRoute

describe('matching more than one route', () => {
  it('data route: a more specific match that succeeds wins outright — no cascade needed', async () => {
    const specific = dataRoute(
      '/posts/:slug',
      ['slug'],
      defineDataRoute({
        handler: (request) =>
          request.params.slug === 'known'
            ? new Response('specific: known post', { status: 200 })
            : new Response('specific: not found', { status: 404 }),
      }),
    )
    const catchAll = dataRoute(
      '/posts/*rest',
      ['rest'],
      defineDataRoute({
        handler: (request) =>
          new Response(`catch-all: ${request.params.rest ?? ''}`, { status: 200 }),
      }),
    )
    const app = await appWithRoutes([specific, catchAll])

    const res = await app.fetch(new Request('http://localhost/posts/known'))
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'specific: known post')
  })

  it('page route: a more specific match that succeeds wins outright, status 200', async () => {
    const specific = pageRoute(
      '/pages/:slug',
      ['slug'],
      defineRoute({
        machines: [],
        render: (ctx: any, request: any) => {
          if (request.params.slug !== 'known') {
            ctx.response.status = 404
            return html`<!doctype html>
              <html>
                <body>specific page: not found</body>
              </html>`
          }
          return html`<!doctype html>
            <html>
              <body>specific page: known</body>
            </html>`
        },
      }),
    )
    const catchAll = pageRoute(
      '/pages/*rest',
      ['rest'],
      defineRoute({
        machines: [],
        render: () => html`<!doctype html>
          <html>
            <body>catch-all page</body>
          </html>`,
      }),
    )
    const app = await appWithRoutes([specific, catchAll])

    const res = await app.fetch(new Request('http://localhost/pages/known'))
    assert.equal(res.status, 200)
    assert.ok((await res.text()).includes('specific page: known'))
  })

  it('a path matching no route at all still 404s normally (no candidates to cascade through)', async () => {
    const app = await appWithRoutes([])
    const res = await app.fetch(new Request('http://localhost/nothing-matches-this'))
    assert.equal(res.status, 404)
  })
})

describe('the 404 convention (a 404.stator/404.ts file) composes with cascading', () => {
  it('a 404 page answers 404 without setting the status, and is not cacheable', async () => {
    const notFound = pageRoute(
      '/*__stator_notfound__',
      ['__stator_notfound__'],
      defineRoute({ machines: [], render: () => html`<h1>Not here.</h1>` }),
      true,
    )
    const store = new MachineStore([], new InMemoryStore())
    const app = await buildHonoApp({
      secret: appSecret(undefined),
      routes: sortRoutes([notFound]),
      store,
      caching: { sMaxAge: 60, staleWhileRevalidate: 300 },
    })
    const miss = await app.fetch(new Request('http://localhost/nope'))
    assert.equal(miss.status, 404)
    assert.match(await miss.text(), /Not here\./)
    assert.equal(miss.headers.get('cache-control'), null)
  })

  it('a 404 page may still set its own status', async () => {
    const gone = pageRoute(
      '/*__stator_notfound__',
      ['__stator_notfound__'],
      defineRoute({
        machines: [],
        render: (ctx) => {
          ctx.response.status = 410
          return html`<h1>Gone.</h1>`
        },
      }),
      true,
    )
    const app = await appWithRoutes([gone])
    assert.equal((await app.fetch(new Request('http://localhost/nope'))).status, 410)
  })
})

describe('cascading never crosses the suffixed-vs-bare-param boundary', () => {
  it("a suffixed param route's 404 does NOT cascade into its bare sibling — wrong content-type, not just wrong status", async () => {
    // examples/live-poll's real shape: a JSON data route on the suffixed
    // pattern, an HTML page on the bare one, at the exact same position.
    // Both structurally match a literal URL like /p/nope.json — the bare
    // route's regex doesn't exclude dots — but sortRoutes ranking the
    // suffixed one first was always meant to be TERMINAL (its own doc
    // comment: "so /p/:id.json wins /p/abc.json before /p/:id can
    // swallow it"), not just tried-first. Cascading into the bare route
    // would hand back HTML for a request that explicitly asked for JSON.
    const jsonData = dataRoute(
      '/p/:id.json',
      ['id'],
      defineDataRoute({
        handler: () => Response.json({ error: 'no such poll' }, { status: 404 }),
      }),
    )
    const htmlPage = pageRoute(
      '/p/:id',
      ['id'],
      defineRoute({
        machines: [],
        render: () => html`<!doctype html>
          <html>
            <body>the poll page (always 200, never checks existence here)</body>
          </html>`,
      }),
    )
    const app = await appWithRoutes([jsonData, htmlPage])

    const res = await app.fetch(new Request('http://localhost/p/nope1234.json'))
    assert.equal(res.status, 404)
    assert.ok(res.headers.get('content-type'))
    assert.ok(res.headers.get('content-type')!.includes('json'))
    assert.deepStrictEqual(await res.json(), { error: 'no such poll' })
  })

  it('a bare param route on its own (no suffixed sibling) still 404s normally — this is about the pairing, not bare params generally', async () => {
    const htmlPage = pageRoute(
      '/p/:id',
      ['id'],
      defineRoute({
        machines: [],
        render: (ctx: any) => {
          ctx.response.status = 404
          return html`<!doctype html>
            <html>
              <body>no such poll</body>
            </html>`
        },
      }),
    )
    const app = await appWithRoutes([htmlPage])

    const res = await app.fetch(new Request('http://localhost/p/nope'))
    assert.equal(res.status, 404)
  })

  it("a suffixed param route's 404 ALSO does not cascade into a rest/catch-all sibling — the same wrong-content-type failure, just via a different candidate kind", async () => {
    // A rest segment can never carry a suffix of its own (filePathToRoute
    // rejects [...name].ext outright), so it's exactly as wrong a
    // fallback for a suffixed 404 as a bare param is — a winning suffixed
    // match must be unconditionally terminal, not just "don't cascade
    // into bare specifically".
    const jsonData = dataRoute(
      '/p/:id.json',
      ['id'],
      defineDataRoute({
        handler: () => Response.json({ error: 'no such poll' }, { status: 404 }),
      }),
    )
    const htmlCatchAll = pageRoute(
      '/p/*rest',
      ['rest'],
      defineRoute({
        machines: [],
        render: () => html`<!doctype html>
          <html>
            <body>generic catch-all page</body>
          </html>`,
      }),
    )
    const app = await appWithRoutes([jsonData, htmlCatchAll])

    const res = await app.fetch(new Request('http://localhost/p/nope1234.json'))
    assert.equal(res.status, 404)
    assert.ok(res.headers.get('content-type'))
    assert.ok(res.headers.get('content-type')!.includes('json'))
    assert.deepStrictEqual(await res.json(), { error: 'no such poll' })
  })
})

const doc = (text: string) => html`<!doctype html>
  <html>
    <body>${text}</body>
  </html>`

describe('pass: a route hands the request to the next that matches', () => {
  const specific = () =>
    dataRoute(
      '/posts/:slug',
      ['slug'],
      defineDataRoute({
        handler: (request, { pass }) =>
          request.params.slug === 'known' ? new Response('specific: known') : pass(),
      }),
    )
  const catchAll = () =>
    dataRoute(
      '/posts/*rest',
      ['rest'],
      defineDataRoute({ handler: (request) => new Response(`catch-all: ${request.params.rest}`) }),
    )

  it('a data route that passes is not the answer, and the catch-all is', async () => {
    const app = await appWithRoutes([specific(), catchAll()])
    const res = await app.fetch(new Request('http://localhost/posts/unknown'))
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'catch-all: unknown')
  })

  it('a page that passes is not the answer, and nothing after the call runs', async () => {
    let after = 0
    const page = pageRoute(
      '/pages/:slug',
      ['slug'],
      defineRoute({
        machines: [],
        render: (ctx, request) => {
          if (request.params.slug !== 'known') ctx.response.pass()
          after++
          return doc('specific page')
        },
      }),
    )
    const rest = pageRoute(
      '/pages/*rest',
      ['rest'],
      defineRoute({ machines: [], render: () => doc('catch-all page') }),
    )
    const app = await appWithRoutes([page, rest])
    const res = await app.fetch(new Request('http://localhost/pages/other'))
    assert.equal(res.status, 200)
    assert.ok((await res.text()).includes('catch-all page'))
    assert.equal(after, 0)
  })

  it('is a bare 404 when every route passes and the app has no not-found page', async () => {
    const app = await appWithRoutes([specific()])
    const res = await app.fetch(new Request('http://localhost/posts/unknown'))
    assert.equal(res.status, 404)
  })

  it('is the not-found page when every route passes and the app has one', async () => {
    const notFound = pageRoute(
      '/*__stator_notfound__',
      ['__stator_notfound__'],
      defineRoute({ machines: [], render: () => doc('the not-found page') }),
      true,
    )
    const app = await appWithRoutes([specific(), notFound])
    const res = await app.fetch(new Request('http://localhost/posts/unknown'))
    assert.equal(res.status, 404)
    assert.ok((await res.text()).includes('the not-found page'))
  })
})

describe('a 404 is final', () => {
  const missing = () =>
    pageRoute(
      '/pages/:slug',
      ['slug'],
      defineRoute({
        machines: [],
        render: (ctx) => {
          ctx.response.status = 404
          return doc('this page: not found')
        },
      }),
    )
  const rest = () =>
    pageRoute(
      '/pages/*rest',
      ['rest'],
      defineRoute({ machines: [], render: () => doc('catch-all page') }),
    )
  const notFound = () =>
    pageRoute(
      '/*__stator_notfound__',
      ['__stator_notfound__'],
      defineRoute({ machines: [], render: () => doc('the not-found page') }),
      true,
    )

  it('a page’s 404 does not fall to a catch-all', async () => {
    const app = await appWithRoutes([missing(), rest()])
    const res = await app.fetch(new Request('http://localhost/pages/none'))
    assert.equal(res.status, 404)
    assert.ok((await res.text()).includes('this page: not found'))
  })

  it('a page’s 404 is shown by the app’s not-found page when there is one', async () => {
    const app = await appWithRoutes([missing(), rest(), notFound()])
    const res = await app.fetch(new Request('http://localhost/pages/none'))
    assert.equal(res.status, 404)
    const body = await res.text()
    assert.ok(body.includes('the not-found page'))
    assert.ok(!body.includes('this page: not found'))
  })

  it('a data route’s 404 is its own response, with or without a not-found page', async () => {
    const data = dataRoute(
      '/api/:id',
      ['id'],
      defineDataRoute({
        handler: () =>
          new Response('{"error":"no such thing"}', {
            status: 404,
            headers: { 'X-Mine': 'yes' },
          }),
      }),
    )
    for (const routes of [[data], [data, notFound()]]) {
      const app = await appWithRoutes(routes)
      const res = await app.fetch(new Request('http://localhost/api/9'))
      assert.equal(res.status, 404)
      assert.equal(res.headers.get('x-mine'), 'yes')
      assert.equal(await res.text(), '{"error":"no such thing"}')
    }
  })

  it('a path nothing matches is the not-found page', async () => {
    const app = await appWithRoutes([missing(), notFound()])
    const res = await app.fetch(new Request('http://localhost/elsewhere'))
    assert.equal(res.status, 404)
    assert.ok((await res.text()).includes('the not-found page'))
  })
})

describe('a page that stops with no markup of its own', () => {
  const notFoundPage = () =>
    pageRoute(
      '/*__stator_notfound__',
      ['__stator_notfound__'],
      defineRoute({ machines: [], render: () => doc('the not-found page') }),
      true,
    )

  it('notFound() answers 404 and runs nothing after it', async () => {
    let after = 0
    const page = pageRoute(
      '/pages/:slug',
      ['slug'],
      defineRoute({
        machines: [],
        render: (ctx, request) => {
          if (request.params.slug !== 'known') return ctx.response.notFound()
          after++
          return doc('the page')
        },
      }),
    )
    const bare = await (await appWithRoutes([page])).fetch(
      new Request('http://localhost/pages/none'),
    )
    assert.equal(bare.status, 404)
    assert.equal(await bare.text(), '')

    const shown = await (await appWithRoutes([page, notFoundPage()])).fetch(
      new Request('http://localhost/pages/none'),
    )
    assert.equal(shown.status, 404)
    assert.ok((await shown.text()).includes('the not-found page'))
    assert.equal(after, 0)
  })

  it('status = 404 and a return of nothing is the same answer', async () => {
    const page = pageRoute(
      '/pages/:slug',
      ['slug'],
      defineRoute({
        machines: [],
        render: (ctx) => {
          ctx.response.status = 404
          return
        },
      }),
    )
    const res = await (await appWithRoutes([page, notFoundPage()])).fetch(
      new Request('http://localhost/pages/none'),
    )
    assert.equal(res.status, 404)
    assert.ok((await res.text()).includes('the not-found page'))
  })

  it('a return of nothing under another status is that status with an empty body', async () => {
    const page = pageRoute(
      '/old',
      [],
      defineRoute({
        machines: [],
        render: (ctx) => {
          ctx.response.status = 302
          ctx.response.headers.set('Location', '/new')
          return
        },
      }),
    )
    const res = await (await appWithRoutes([page])).fetch(new Request('http://localhost/old'))
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/new')
    assert.equal(await res.text(), '')
  })

  it('pass() reads the same written with a return', async () => {
    const data = dataRoute(
      '/media/:name',
      ['name'],
      defineDataRoute({
        handler: (request, { pass }) => {
          if (request.params.name !== 'thumb') return pass()
          return new Response('a thumbnail')
        },
      }),
    )
    const rest = dataRoute(
      '/media/*path',
      ['path'],
      defineDataRoute({ handler: () => new Response('the original') }),
    )
    const app = await appWithRoutes([data, rest])
    assert.equal(
      await (await app.fetch(new Request('http://localhost/media/thumb'))).text(),
      'a thumbnail',
    )
    assert.equal(
      await (await app.fetch(new Request('http://localhost/media/other'))).text(),
      'the original',
    )
  })
})

describe('redirect(): a page sends the visitor somewhere else', () => {
  const page = (redirect: (response: RouteResponseContext) => never) =>
    pageRoute('/go', [], defineRoute({ machines: [], render: (ctx) => redirect(ctx.response) }))
  const go = async (redirect: (response: RouteResponseContext) => never) =>
    (await appWithRoutes([page(redirect)])).fetch(new Request('http://localhost/go'))

  it('is the status and the path, with an empty body', async () => {
    const res = await go((r) => r.redirect('/login?next=%2Fprofile', 302))
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/login?next=%2Fprofile')
    assert.equal(await res.text(), '')
    assert.equal((await go((r) => r.redirect('/new', 301))).status, 301)
    assert.equal((await go((r) => r.redirect('/new', 308))).status, 308)
  })

  it('takes a path built in place, and one safeLocalPath has looked at', async () => {
    const slug = 'new-name'
    const built = await go((r) => r.redirect(`/posts/${slug}`, 301))
    assert.equal(built.headers.get('location'), '/posts/new-name')
    const next: string | null = 'https://evil.example/x'
    const checked = await go((r) => r.redirect(safeLocalPath(next, '/home'), 302))
    assert.equal(checked.headers.get('location'), '/home')
  })

  it('is a type error for a string that is not known to be a path, or with no status', () => {
    const next: string = '/anywhere'
    const calls = (r: RouteResponseContext) => [
      // @ts-expect-error a string from elsewhere goes through safeLocalPath first
      () => r.redirect(next, 302),
      // @ts-expect-error another origin needs { external: true }
      () => r.redirect('https://accounts.example.com/authorize', 302),
      // @ts-expect-error the status is said each time
      () => r.redirect('/login'),
      // @ts-expect-error 200 is not a redirect
      () => r.redirect('/login', 200),
    ]
    assert.equal(typeof calls, 'function')
  })

  it('throws for a target that would leave the site, however it got past the types', async () => {
    for (const target of ['https://evil.example/x', '//evil.example/x', '/\\evil.example']) {
      const res = await go((r) => r.redirect(target as `/${string}`, 302))
      assert.equal(res.status, 500, target)
      assert.equal(res.headers.get('location'), null, target)
    }
  })

  it('throws for a status that is not a redirect', async () => {
    assert.equal((await go((r) => r.redirect('/new', 200 as never))).status, 500)
  })

  it('goes to another origin when the app says so, and never to a script', async () => {
    const out = await go((r) =>
      r.redirect('https://accounts.example.com/authorize?x=1', 302, { external: true }),
    )
    assert.equal(out.status, 302)
    assert.equal(out.headers.get('location'), 'https://accounts.example.com/authorize?x=1')
    const script = await go((r) => r.redirect('javascript:alert(1)', 302, { external: true }))
    assert.equal(script.status, 500)
  })
})

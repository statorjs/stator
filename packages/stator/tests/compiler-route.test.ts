import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compile } from '../src/compiler/compile.ts'
import { CompileError } from '../src/compiler/diagnostics.ts'

describe('compiler: route pages (stage 3)', () => {
  it('compiles a route .stator to GET = defineRoute with reads + render', () => {
    const src = `---
import CartMachine from '../machines/cart.ts'
import ProductsMachine from '../machines/products.ts'
import CustomerLayout from '../templates/customer-layout.stator'
import ProductList from '../templates/product-list.stator'

const [cart, products] = Stator.reads([CartMachine, ProductsMachine])
---
<CustomerLayout cart={cart}><ProductList products={products} cart={cart} /></CustomerLayout>`

    const { serverCode } = compile(src, {
      id: 'routes/index.stator',
      kind: 'route',
    })

    assert.ok(serverCode.includes("import { defineRoute } from '@statorjs/stator/server'"))
    assert.ok(serverCode.includes('export const GET = defineRoute({'))
    // Emitted under the new name, whichever spelling the fence used.
    assert.ok(serverCode.includes('machines: [CartMachine, ProductsMachine],'))
    assert.ok(serverCode.includes('render: (__ctx, __req) => {'))
    // positional binding via runtime machine .name keys, typed as the editor types them
    assert.ok(
      serverCode.includes(
        'const [cart, products] = [__ctx[CartMachine.name] as __InstanceOf<typeof CartMachine>, __ctx[ProductsMachine.name] as __InstanceOf<typeof ProductsMachine>]',
      ),
    )
    assert.ok(serverCode.includes('return html`'))
  })

  describe('machines as a function of the request', () => {
    const page = (fence: string) => `---
import Cart from '../machines/cart.ts'
import Orders from '../machines/orders.ts'
${fence}
---
<p>{read(orders, (o) => o.count)}</p>`
    const compiled = (fence: string) =>
      compile(page(fence), { id: 'routes/orgs/[org].stator', kind: 'route' }).serverCode

    it('is lifted out of the page as written, and the page is handed its machines in order', () => {
      const code = compiled(
        'const [cart, orders] = Stator.machines((request) => [Cart, Orders.at(request.params.org)])',
      )
      assert.ok(
        code.includes('machines: (request) => [Cart, Orders.at(request.params.org)],'),
        code,
      )
      // What the route's machines are known to be before any request.
      assert.ok(code.includes('__machines: [Cart, Orders],'))
      assert.ok(code.includes('render: (__ctx, __req, __m) => {'))
      assert.ok(
        code.includes(
          'const [cart, orders] = [__m[0] as __InstanceOf<typeof Cart>, ' +
            '__m[1] as __InstanceOf<typeof Orders>]',
        ),
        code,
      )
    })

    it('refuses a body of statements, which is where work would go', () => {
      assert.throws(
        () =>
          compiled(
            'const [cart, orders] = Stator.machines((request) => {\n' +
              '  const org = request.params.org\n  return [Cart, Orders.at(org)]\n})',
          ),
        /is an arrow that returns its array directly/,
      )
    })

    it('takes a key read from the request in the ways a key is read', () => {
      for (const key of [
        'request.params.org',
        'request.claims<{ org: string }>()?.org',
        "request.headers.get('x-org')",
        "request.query.org ?? 'northwind'",
        'request.params.org.toLowerCase()',
        '`${request.params.region}-${request.params.org}`',
        'DEFAULT_ORG',
        "'northwind'",
      ]) {
        const code = compiled(
          `const [cart, orders] = Stator.machines((request) => [Cart, Orders.at(${key})])`,
        )
        assert.ok(code.includes(`Orders.at(${key})`), key)
      }
      // The request taken apart in the parameter is still the request.
      assert.ok(
        compiled(
          'const [cart, orders] = Stator.machines(({ params }) => [Cart, Orders.at(params.org)])',
        ).includes('machines: ({ params }) => [Cart, Orders.at(params.org)],'),
      )
    })

    it('refuses a key that calls anything but the request, and says where a change of shape goes', () => {
      for (const [key, named] of [
        ['slugOf(request.params.org)', 'slugOf(request.params.org)'],
        ['Number(request.params.id)', 'Number(request.params.id)'],
        ['counter.next()', 'counter.next()'],
        ['request.params.a + request.params.b', 'request.params.a + request.params.b'],
        ['await lookup(request)', 'await lookup(request)'],
      ] as const) {
        assert.throws(
          () =>
            compiled(
              `const [cart, orders] = Stator.machines((request) => [Cart, Orders.at(${key})])`,
            ),
          (err: unknown) =>
            err instanceof CompileError &&
            err.message.includes(`"${named}" is not that`) &&
            /is the key schema's job, on the machine/.test(err.message),
          key,
        )
      }
    })

    it('refuses an item that is not a machine', () => {
      assert.throws(
        () =>
          compiled('const [cart, orders] = Stator.machines((request) => [Cart, pick(request)])'),
        /each item is a machine, or Machine\.at\(key\)\. "pick\(request\)" is neither/,
      )
    })

    it('refuses one that uses a name the frontmatter declares', () => {
      assert.throws(
        () =>
          compiled(
            "const org = 'acme'\n" +
              'const [cart, orders] = Stator.machines(() => [Cart, Orders.at(org)])',
          ),
        (err: unknown) =>
          err instanceof CompileError &&
          /uses "org", which the frontmatter declares/.test(err.message) &&
          /Read what it needs from its request/.test(err.message),
      )
    })

    it('refuses the request marker inside it, which is its argument there', () => {
      assert.throws(
        () =>
          compiled(
            'const [cart, orders] = Stator.machines(() => [Cart, Orders.at(Stator.request.params.org)])',
          ),
        /uses a Stator marker\. Inside it the request is its argument/,
      )
    })

    it('refuses one whose array is not written in place', () => {
      assert.throws(
        () => compiled('const [cart, orders] = Stator.machines((request) => listFor(request))'),
        /is an arrow that returns its array directly/,
      )
    })

    it('says what to write for Machine.at(key) in a list', () => {
      assert.throws(
        () =>
          compiled(
            'const [cart, orders] = Stator.machines([Cart, Orders.at(Stator.request.params.org)])',
          ),
        (err: unknown) =>
          err instanceof CompileError &&
          /names an instance for this request/.test(err.message) &&
          /Stator\.machines\(\(request\) => \[/.test(err.message),
      )
    })

    it('leaves a page with a list of machines as it was', () => {
      const src = `---
import Cart from '../machines/cart.ts'
const [cart] = Stator.machines([Cart])
---
<p>{read(cart, (c) => c.count)}</p>`
      const { serverCode } = compile(src, { id: 'routes/index.stator', kind: 'route' })
      assert.ok(serverCode.includes('machines: [Cart],'))
      assert.ok(serverCode.includes('render: (__ctx, __req) => {'))
      assert.ok(!serverCode.includes('__machines'))
    })
  })

  describe('a page that reads who is looking', () => {
    const emitted = (frontmatter: string) =>
      compile(`---\n${frontmatter}\n---\n<p>{String(x)}</p>`, {
        id: 'routes/index.stator',
        kind: 'route',
      }).serverCode.includes('session: true,')

    it('is given the session when it reads Stator.request.session', () => {
      assert.ok(emitted('const x = Stator.request.session'))
      assert.ok(emitted('const { session: x } = Stator.request'))
    })

    it('is given the session when the request is handed on whole', () => {
      assert.ok(emitted('const req = Stator.request\nconst x = req'))
      assert.ok(emitted('const { params, ...x } = Stator.request'))
      assert.ok(emitted('const x = String(Stator.request)'))
    })

    it('is not given one when it reads only other parts of the request', () => {
      assert.ok(!emitted('const x = Stator.request.params.id'))
      assert.ok(!emitted('const { params: x, query } = Stator.request'))
      assert.ok(!emitted('const x = Stator.request.claims()'))
    })
  })

  it('emits live: true for the // @stator live pragma', () => {
    const src = `---
// @stator live
import AdminMachine from '../machines/admin.ts'
const [admin] = Stator.reads([AdminMachine])
---
<div>{read(admin, a => a.activeCartCount)}</div>`
    const { serverCode } = compile(src, {
      id: 'routes/admin.stator',
      kind: 'route',
    })
    assert.ok(serverCode.includes('live: true,'))
  })

  it('rewrites Stator.request / Stator.response in a route', () => {
    const src = `---
const lang = Stator.request.headers.get('accept-language')
Stator.response.headers.set('x-test', '1')
---
<p>{lang}</p>`
    const { serverCode } = compile(src, {
      id: 'routes/x.stator',
      kind: 'route',
    })
    assert.ok(serverCode.includes("const lang = __req.headers.get('accept-language')"))
    assert.ok(serverCode.includes("__ctx.response.headers.set('x-test', '1')"))
  })

  describe('Stator.machines, and Stator.reads as its deprecated old name', () => {
    const route = (fence: string) =>
      `---\nimport Cart from '../machines/cart.ts'\nimport Prices from '../machines/prices.ts'\n${fence}\n---\n<p>{read(cart, (c) => c.total)}</p>`
    const serverOf = (fence: string) =>
      compile(route(fence), { id: 'routes/x.stator', kind: 'route' }).serverCode

    it('Stator.machines lowers to the same bindings and a machines: config', () => {
      const code = serverOf('const [cart, prices] = Stator.machines([Cart, Prices])')
      assert.ok(code.includes('machines: [Cart, Prices],'))
      assert.ok(!code.includes('reads:'))
      assert.ok(
        code.includes(
          'const [cart, prices] = [__ctx[Cart.name] as __InstanceOf<typeof Cart>, __ctx[Prices.name] as __InstanceOf<typeof Prices>]',
        ),
      )
    })

    it('Stator.reads compiles to exactly what Stator.machines does', () => {
      assert.equal(
        serverOf('const [cart, prices] = Stator.reads([Cart, Prices])'),
        serverOf('const [cart, prices] = Stator.machines([Cart, Prices])'),
      )
    })

    it('two calls of one spelling still combine', () => {
      const code = serverOf(
        'const [cart] = Stator.machines([Cart])\nconst [prices] = Stator.machines([Prices])',
      )
      assert.ok(code.includes('machines: [Cart, Prices],'))
    })

    it('both spellings in one fence is an error at the second, naming the one to keep', () => {
      assert.throws(
        () =>
          serverOf(
            'const [cart] = Stator.machines([Cart])\nconst [prices] = Stator.reads([Prices])',
          ),
        (e: unknown) => {
          assert.ok(e instanceof CompileError)
          assert.match(
            e.message,
            /uses both Stator\.machines and Stator\.reads — keep Stator\.machines \(Stator\.reads is its old name\)/,
          )
          assert.equal(e.loc?.line, 5)
          return true
        },
      )
    })

    it('names the spelling used when it is misplaced or malformed', () => {
      assert.throws(
        () => compile(`---\nconst [x] = Stator.machines([M])\n---\n<p/>`, { kind: 'component' }),
        /Stator\.machines\(\) is only available in a route page/,
      )
      assert.throws(
        () => serverOf('const [cart] = Stator.machines(Cart)'),
        /Stator\.machines\(\.\.\.\) takes an array of machines/,
      )
      assert.throws(
        () => serverOf('const [cart] = Stator.reads(Cart)'),
        /Stator\.reads\(\.\.\.\) takes an array of machines/,
      )
    })

    it('Stator.props in a route points at Stator.machines, with the old name for older releases', () => {
      assert.throws(
        () =>
          compile(`---\nconst { x } = Stator.props<{ x: number }>()\n---\n<p>{x}</p>`, {
            kind: 'route',
          }),
        /Use Stator\.machines\(\[\.\.\.\]\) \(Stator\.reads before 3\.1\) to access machines/,
      )
    })

    it('Stator.machines in the template markup is the frontmatter-only error', () => {
      assert.throws(
        () => compile(`---\n---\n<p>{Stator.machines([])}</p>`, { kind: 'component' }),
        /only available in a route page's frontmatter/,
      )
    })
  })

  it('errors on an unknown pragma', () => {
    const src = `---\n// @stator liev\n---\n<p>x</p>`
    assert.throws(() => compile(src, { id: 'routes/x.stator', kind: 'route' }), /unknown pragma/)
  })

  describe('capability matrix', () => {
    it('errors: Stator.reads in a component', () => {
      const src = `---\nconst [x] = Stator.reads([M])\n---\n<p/>`
      assert.throws(() => compile(src, { kind: 'component' }), /only available in a route/)
    })
    it('errors: Stator.props in a route', () => {
      const src = `---\nconst { x } = Stator.props<{ x: number }>()\n---\n<p>{x}</p>`
      assert.throws(() => compile(src, { kind: 'route' }), /not available in a route/)
    })
    it('errors: Stator.request in a component', () => {
      const src = `---\nconst h = Stator.request.headers\n---\n<p/>`
      try {
        compile(src, { kind: 'component' })
        throw new Error('expected throw')
      } catch (e) {
        assert.ok(e instanceof CompileError)
        assert.ok((e as CompileError).message.includes('only available in a route'))
      }
    })
    it('errors: Stator used on its own, at its line', () => {
      for (const fence of [
        'const { response } = Stator',
        'const s = Stator',
        'use(Stator)',
        'const o = { Stator }',
      ]) {
        try {
          compile(`---\nconst a = 1\n${fence}\n---\n<p/>`, { kind: 'route' })
          throw new Error(`expected throw for: ${fence}`)
        } catch (e) {
          assert.ok(e instanceof CompileError, fence)
          assert.match((e as CompileError).message, /`Stator` is not a value/)
          assert.equal((e as CompileError).loc?.line, 3)
        }
      }
    })
    it('takes Stator as the left side of a member, and the name elsewhere', () => {
      const ok = [
        'const { params } = Stator.request',
        'Stator.response.status = 404',
        'const o = { Stator: 1 }\nconst n = o.Stator',
        'type T = { Stator: string }',
      ]
      for (const fence of ok) {
        compile(`---\n${fence}\n---\n<p/>`, { id: 'routes/x.stator', kind: 'route' })
      }
    })
    it('errors: // @stator live in a component', () => {
      const src = `---\n// @stator live\n---\n<p/>`
      assert.throws(() => compile(src, { kind: 'component' }), /only valid in a route/)
    })
  })
})

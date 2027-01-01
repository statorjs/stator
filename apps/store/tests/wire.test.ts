import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDevApp, type DevApp } from '@statorjs/stator/dev'

/**
 * The thin wire layer: a few requests proving the binding between machines
 * and pages — render, dispatch, patch, gate. The logic itself is covered by
 * the machine tests; these exist so the wiring can't silently detach.
 */

const here = dirname(fileURLToPath(import.meta.url))
let app: DevApp

before(
  async () => {
    app = await createDevApp({
      root: resolve(here, '..'),
      machinesDir: resolve(here, '../machines'),
      routesDir: resolve(here, '../routes'),
      staticDir: resolve(here, '../static'),
    })
  },
  { timeout: 30_000 },
)

after(async () => {
  await app.close()
})

async function session(path: string): Promise<string> {
  const res = await app.fetch(new Request(`http://test${path}`))
  assert.equal(res.status, 200)
  return res.headers.get('set-cookie')!.split(';')[0]!
}

function post(cookie: string, route: string, machine: string, event: object) {
  return app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': route,
        Cookie: cookie,
      },
      body: JSON.stringify({ machine, event }),
    }),
  )
}

describe('the wire contract', () => {
  it('renders the catalog with cards and plates', async () => {
    const res = await app.fetch(new Request('http://test/c/all'))
    const html = await res.text()
    assert.ok(html.includes('href="/p/')) // a product card links to its PDP
    assert.ok(html.includes('--plate-upper:'))
  })

  it('ADD from the product page commits and patches it; the cart page then lists the item', async () => {
    const cookie = await session('/p/ketch')
    const res = await post(cookie, 'GET /p/ketch', 'CartMachine', {
      type: 'ADD',
      sku: 'ketch--squid-ink--43',
    })
    const body = (await res.json()) as { committed: boolean; patches: Array<{ op: string }> }
    assert.equal(body.committed, true)
    assert.ok(body.patches.length > 0) // the header's cart count
    const cart = await (
      await app.fetch(new Request('http://test/cart', { headers: { Cookie: cookie } }))
    ).text()
    assert.ok(cart.includes('ketch--squid-ink--43'))
  })

  it('ADD is refused from a page that does not offer it', async () => {
    const cookie = await session('/cart')
    const res = await post(cookie, 'GET /cart', 'CartMachine', {
      type: 'ADD',
      sku: 'ketch--squid-ink--43',
    })
    assert.equal(res.status, 403)
    assert.match(((await res.json()) as { error: string }).error, /offers no event "ADD"/)
  })

  it('a forged admin restock is gated: HTTP 200, committed false, zero patches', async () => {
    const cookie = await session('/admin')
    const res = await post(cookie, 'GET /admin', 'AdminMachine', {
      type: 'REQUEST_RESTOCK',
      sku: 'the-longshore--kelp--42',
    })
    const body = (await res.json()) as { committed: boolean; patches: unknown[] }
    assert.equal(res.status, 200)
    assert.equal(body.committed, false)
    assert.deepStrictEqual(body.patches, [])
  })

  it('a forged CHARGE_APPROVED is hard-rejected: 403 (server-only), no fake settlement', async () => {
    // Unlike the restock above (an unhandled event → soft guard-drop 200), the
    // charge completions are declared `serverOnly` — a forged settlement is a
    // paid order without a charge, so the wire boundary rejects it outright.
    const cookie = await session('/cart')
    const res = await post(cookie, 'GET /cart', 'CartMachine', {
      type: 'CHARGE_APPROVED',
      receiptId: 'forged',
      amountCents: 0,
      summary: 'free stuff',
      items: [],
    })
    assert.equal(res.status, 403)
    assert.match(((await res.json()) as { error: string }).error, /server-only/)
  })

  it('checkout form values travel as forms, guards decide the state', async () => {
    const cookie = await session('/cart')
    await post(cookie, 'GET /p/mudlark', 'CartMachine', { type: 'ADD', sku: 'mudlark--kelp--40' })
    await post(cookie, 'GET /checkout', 'CartMachine', { type: 'BEGIN_CHECKOUT' })
    const form = new URLSearchParams({ name: 'W', email: 'not-an-email' })
    const submit = await app.fetch(
      new Request('http://test/checkout/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
        body: form,
      }),
    )
    // The refused dispatch names the bounced step in the redirect…
    const directives = (await submit.json()) as { directives: Array<{ to: string }> }
    assert.equal(directives.directives[0]?.to, '/checkout?refused=contact')
    // …the guard kept the flow on step 1, and the page says why.
    const page = await (
      await app.fetch(
        new Request('http://test/checkout?refused=contact', { headers: { Cookie: cookie } }),
      )
    ).text()
    assert.ok(page.includes("Who's it for?"))
    assert.ok(page.includes("That didn't clear"))
  })
})

describe('placing an order', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const form = (cookie: string, path: string, fields: Record<string, string>) =>
    app.fetch(
      new Request(`http://test${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
        body: new URLSearchParams(fields),
      }),
    )
  /** What the product page says is in stock, which is the inventory's count. */
  const stockMap = async (slug: string): Promise<Record<string, number>> => {
    const html = await (await app.fetch(new Request(`http://test/p/${slug}`))).text()
    const attr = / stock="([^"]*)"/.exec(html)?.[1] ?? '{}'
    return JSON.parse(attr.replaceAll('&quot;', '"').replaceAll('&#34;', '"'))
  }
  const stockOf = async (sku: string) => (await stockMap(sku.split('--')[0]!))[sku]
  /** A mudlark nobody else in this file buys, with at least two in stock. */
  const aSku = async (n: number) =>
    Object.entries(await stockMap('mudlark'))
      .filter(([sku, left]) => left >= 2 && sku !== 'mudlark--kelp--40')
      .map(([sku]) => sku)[n]!
  const checkoutPage = async (cookie: string) =>
    (await app.fetch(new Request('http://test/checkout', { headers: { Cookie: cookie } }))).text()

  /** A shopper with `qty` of one thing, at the last step before paying. */
  async function atReview(sku: string, qty: number): Promise<string> {
    const cookie = await session('/cart')
    const product = sku.split('--')[0]
    for (let i = 0; i < qty; i++) {
      await post(cookie, `GET /p/${product}`, 'CartMachine', { type: 'ADD', sku })
    }
    await post(cookie, 'GET /checkout', 'CartMachine', { type: 'BEGIN_CHECKOUT' })
    await form(cookie, '/checkout/contact', { name: 'W', email: 'w@example.harbor' })
    await form(cookie, '/checkout/shipping', { address: '3 Quay Lane', port: 'Gullhaven' })
    return cookie
  }

  it('holds the stock before the card is charged, and confirms when the charge settles', async () => {
    const sku = await aSku(0)
    const before = (await stockOf(sku))!
    const cookie = await atReview(sku, 1)
    await form(cookie, '/checkout/submit', { token: 'tok_ok' })

    // The inventory answered within the request: the item is held, and the
    // charge is under way.
    assert.equal(await stockOf(sku), before - 1)
    assert.ok((await checkoutPage(cookie)).includes('Radioing the bank'))

    await sleep(1300)
    assert.ok((await checkoutPage(cookie)).includes('Order placed'))
    // The home page says what was just bought, to everyone, and names nobody.
    const home = (await (await app.fetch(new Request('http://test/'))).text()).replace(
      /<[^>]+>/g,
      ' ',
    )
    assert.match(home, /JUST SOLD\s+1× /)
    assert.equal(await stockOf(sku), before - 1, 'taken once')
  })

  it('puts the stock back when the card is declined', async () => {
    const sku = await aSku(1)
    const before = (await stockOf(sku))!
    const cookie = await atReview(sku, 2)
    await form(cookie, '/checkout/submit', { token: 'tok_declined' })
    assert.equal(await stockOf(sku), before - 2)

    await sleep(1300)
    assert.ok((await checkoutPage(cookie)).includes('declined'))
    assert.equal(await stockOf(sku), before)
  })

  it('gives the last of something to the first shopper to pay, and charges the second nothing', async () => {
    const sku = await aSku(3)
    const all = (await stockOf(sku))!
    // Both carts hold every one there is. Each was allowed to, when it asked.
    const first = await atReview(sku, all)
    const second = await atReview(sku, all)

    await form(first, '/checkout/submit', { token: 'tok_ok' })
    assert.equal(await stockOf(sku), 0)
    await form(second, '/checkout/submit', { token: 'tok_ok' })

    const page = await checkoutPage(second)
    assert.ok(page.includes('Short on stock'))
    assert.ok(!page.includes('Radioing the bank'), 'no charge was started')
    assert.equal(await stockOf(sku), 0)
  })

  it('cannot be told by a browser that the stock is held', async () => {
    const cookie = await atReview(await aSku(2), 1)
    const res = await post(cookie, 'GET /checkout', 'CartMachine', { type: 'RESERVED' })
    assert.equal(res.status, 403)
  })
})

describe('who is in the shop', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const open: Array<() => void> = []
  after(() => {
    for (const close of open.splice(0)) close()
  })
  let clients = 0

  /** Open a page's live connection, as a browser does once the page loads. */
  async function connect(path: string, pattern: string, cookie?: string) {
    const abort = new AbortController()
    const route = `GET ${path}`
    const client = `floor-${++clients}`
    const res = await app.fetch(
      new Request(
        `http://test/__sse?route=${encodeURIComponent(route)}&client=${client}&pattern=${encodeURIComponent(pattern)}`,
        { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal },
      ),
    )
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    await reader.read()
    const mine = cookie ?? res.headers.get('set-cookie')!.split(';')[0]!
    const close = () => {
      abort.abort()
      reader.cancel().catch(() => {})
    }
    open.push(close)
    await sleep(20)
    return {
      cookie: mine,
      /** What a browser does when its tab is hidden: say so, and let go. */
      hide: async () => {
        await app.fetch(
          new Request(`http://test/__away?route=${encodeURIComponent(route)}&client=${client}`, {
            method: 'POST',
            headers: { Cookie: mine, Origin: 'http://test' },
          }),
        )
        close()
        await sleep(20)
      },
    }
  }
  /** The count in the header, as any page shows it. */
  const hereNow = async () =>
    Number(
      /(\d+) here now/.exec(await (await app.fetch(new Request('http://test/cart'))).text())?.[1],
    )

  it('counts each visitor with a page open once, and stops counting one who goes', async () => {
    const before = await hereNow()
    const ada = await connect('/', '/')
    assert.equal(await hereNow(), before + 1)

    // A second page for the same visitor is the same visitor.
    const second = await connect('/p/mudlark', '/p/:slug', ada.cookie)
    assert.equal(await hereNow(), before + 1)
    const ben = await connect('/p/mudlark', '/p/:slug')
    assert.equal(await hereNow(), before + 2)

    // A hidden tab is a visitor who is not looking.
    await ben.hide()
    assert.equal(await hereNow(), before + 1)
    // One of two pages gone leaves the visitor here. Both gone does not.
    await second.hide()
    assert.equal(await hereNow(), before + 1)
    await ada.hide()
    assert.equal(await hereNow(), before)
  })

  it('cannot be told by a browser that somebody arrived', async () => {
    const cookie = await session('/cart')
    const res = await post(cookie, 'GET /cart', 'FloorMachine', {
      type: 'ARRIVED',
      session: 'made-up',
    })
    assert.equal(res.status, 403)
  })
})

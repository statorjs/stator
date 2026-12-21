import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * The wire contract: what a browser may post to /__events. The rules
 * themselves are tested in cart.test.ts and checkout.test.ts.
 */

const here = dirname(fileURLToPath(import.meta.url))
let app: import('@statorjs/stator/dev').DevApp
let cookie: string

before(async () => {
  const { createDevApp } = await import('@statorjs/stator/dev')
  app = await createDevApp({
    root: resolve(here, '..'),
    machinesDir: resolve(here, '../machines'),
    routesDir: resolve(here, '../routes'),
    staticDir: resolve(here, '../static'),
  })
  const page = await app.fetch(new Request('http://test/checkout'))
  cookie = page.headers.get('set-cookie')!.split(';')[0]!
}, { timeout: 30_000 })

after(async () => {
  await app.close()
})

function post(event: object) {
  return app.fetch(
    new Request('http://test/__events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Stator-Route': 'GET /checkout', Cookie: cookie },
      body: JSON.stringify({ machine: 'CheckoutMachine', event }),
    }),
  )
}

describe('checkout over the wire', () => {
  it('accepts an event the checkout page sends', async () => {
    const res = await post({ type: 'SUBMIT_SHIPPING', name: 'Demo Customer', address: '123 Demo St' })
    assert.equal(res.status, 200)
    assert.equal(((await res.json()) as { committed: boolean }).committed, true)
  })

  it('refuses a payload its schema does not admit: a 422 naming the field', async () => {
    // The first test left the checkout at the payment step.
    const res = await post({ type: 'SUBMIT_PAYMENT', card: '12' })
    assert.equal(res.status, 422)
    const body = (await res.json()) as { committed: boolean; refusal: { code: string; issues: { path: string[] }[] } }
    assert.equal(body.committed, false)
    assert.equal(body.refusal.code, 'invalid')
    assert.deepStrictEqual(body.refusal.issues.map((i) => i.path), [['card']])
  })

  it('refuses CHARGE_OK from a browser: only the charge effect reports it', async () => {
    const res = await post({ type: 'CHARGE_OK', receipt: 'FORGED' })
    assert.equal(res.status, 403)
  })
})

describe('the admin view', () => {
  it('serves in development and is a 404 in production', async () => {
    const dev = await app.fetch(new Request('http://test/admin'))
    assert.equal(dev.status, 200)
    await dev.text()

    const was = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const prod = await app.fetch(new Request('http://test/admin'))
      assert.equal(prod.status, 404)
      await prod.text()
    } finally {
      if (was === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = was
    }
  })
})

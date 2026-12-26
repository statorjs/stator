import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createApp, type StatorApp } from '../src/server/create-app.ts'
import { createDevApp } from '../src/server/dev.ts'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = resolve(here, 'fixtures')

function boot(trustedOrigins: string[]) {
  return createApp({
    machinesDir: resolve(fixtures, 'machines'),
    routesDir: resolve(fixtures, 'routes'),
    trustedOrigins,
  })
}

const VALID = JSON.stringify({ machine: 'CounterMachine', event: { type: 'INCREMENT' } })

function crossSitePost(app: StatorApp, origin: string) {
  return app.fetch(
    new Request('http://localhost/__events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Stator-Route': 'GET /',
        'Sec-Fetch-Site': 'cross-site',
        Origin: origin,
      },
      body: VALID,
    }),
  )
}

describe('crossSiteGuard + trustedOrigins', () => {
  it('allows a cross-site write from a wildcard-trusted subdomain', async () => {
    const app = await boot(['https://*.example.com'])
    assert.equal((await crossSitePost(app, 'https://app.example.com')).status, 200)
  })

  it('allows a cross-site write from an exact-trusted origin', async () => {
    const app = await boot(['https://partner.example.com'])
    assert.equal((await crossSitePost(app, 'https://partner.example.com')).status, 200)
  })

  it('still blocks an untrusted cross-site origin', async () => {
    const app = await boot(['https://*.example.com'])
    const res = await crossSitePost(app, 'https://evil.com')
    assert.equal(res.status, 403)
    assert.ok(((await res.json()) as { error: string }).error.includes('cross-site'))
  })

  it('rejects the suffix-attack origin even with a matching wildcard entry', async () => {
    const app = await boot(['https://*.example.com'])
    assert.equal((await crossSitePost(app, 'https://example.com.evil.com')).status, 403)
  })

  it('403s a cross-site write to an unknown path before route-matching (no 404 leak)', async () => {
    const app = await boot([])
    const res = await app.fetch(
      new Request('http://localhost/api/nope', {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.com' },
      }),
    )
    assert.equal(res.status, 403)
  })

  it('does not guard safe methods (a cross-site GET passes)', async () => {
    const app = await boot([])
    const res = await app.fetch(
      new Request('http://localhost/', {
        headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.com' },
      }),
    )
    assert.equal(res.status, 200)
  })

  it('allows same-site writes by default (Lax posture)', async () => {
    const app = await boot([])
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /',
          'Sec-Fetch-Site': 'same-site',
        },
        body: VALID,
      }),
    )
    assert.equal(res.status, 200)
  })
})

describe('crossSiteGuard strict posture (SameSite=Strict)', () => {
  function bootStrict(trustedOrigins: string[] = []) {
    return createApp({
      machinesDir: resolve(fixtures, 'machines'),
      routesDir: resolve(fixtures, 'routes'),
      trustedOrigins,
      sessions: { cookie: { sameSite: 'Strict' } },
    })
  }
  function sameSitePost(app: StatorApp, origin?: string) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Stator-Route': 'GET /',
      'Sec-Fetch-Site': 'same-site',
    }
    if (origin) headers.Origin = origin
    return app.fetch(
      new Request('http://localhost/__events', { method: 'POST', headers, body: VALID }),
    )
  }

  it('sets the session cookie to SameSite=Strict', async () => {
    const app = await bootStrict()
    const res = await app.fetch(new Request('http://localhost/'))
    assert.ok(res.headers.get('set-cookie'))
    assert.ok(res.headers.get('set-cookie')!.includes('SameSite=Strict'))
  })

  it('sets it in the dev app too', async () => {
    const root = resolve(fixtures, 'guard-sender')
    const app = await createDevApp({
      root,
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
      sessions: { cookie: { sameSite: 'Strict' } },
    })
    try {
      const res = await app.fetch(new Request('http://localhost/'))
      assert.ok(res.headers.get('set-cookie')!.includes('SameSite=Strict'))
    } finally {
      await app.close()
    }
  })

  it('blocks a same-site write not in the allowlist', async () => {
    const app = await bootStrict()
    assert.equal((await sameSitePost(app, 'https://sibling.example.com')).status, 403)
  })

  it('allows a same-site write from an allowlisted subdomain', async () => {
    const app = await bootStrict(['https://*.example.com'])
    assert.equal((await sameSitePost(app, 'https://sibling.example.com')).status, 200)
  })

  it('still allows same-origin writes under strict', async () => {
    const app = await bootStrict()
    const res = await app.fetch(
      new Request('http://localhost/__events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Stator-Route': 'GET /',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: VALID,
      }),
    )
    assert.equal(res.status, 200)
  })
})

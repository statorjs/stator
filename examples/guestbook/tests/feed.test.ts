import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { escapeXml, renderFeed } from '../lib/feed.ts'


/**
 * The RSS feed: the builder's escaping tested directly (signatures are
 * visitor-typed text), and the /feed.xml route end-to-end through a real
 * dev app — same BookMachine the page reads, different output plane.
 */

describe('feed rendering', () => {
  it('escapes visitor text so a signature cannot inject markup', () => {
    assert.equal(escapeXml(`<script>&"'`), '&lt;script&gt;&amp;&quot;&apos;')
  })

  it('renders entries newest-first with RFC-822 dates and stable guids', () => {
    const xml = renderFeed(
      [
        { id: 'e2', name: 'Ketil', message: 'From a train.', signedAt: 86_400_000 },
        { id: 'e1', name: 'Marisol <3', message: 'Guestbooks & trains.', signedAt: 0 },
      ],
      'http://test',
    )
    assert.ok(xml.includes('<pubDate>Fri, 02 Jan 1970 00:00:00 GMT</pubDate>'))
    assert.ok(xml.includes('<guid isPermaLink="false">e2</guid>'))
    assert.ok(xml.includes('Marisol &lt;3 signed the book'))
    assert.ok(xml.includes('Guestbooks &amp; trains.'))
    assert.ok((xml.indexOf('e2')) < (xml.indexOf('e1')))
  })
})

describe('the /feed.xml route', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  let app: import('@statorjs/stator/dev').DevApp

  before(async () => {
    const { createDevApp } = await import('@statorjs/stator/dev')
    app = await createDevApp({
      root: resolve(here, '..'),
      machinesDir: resolve(here, '../machines'),
      routesDir: resolve(here, '../routes'),
    })
  }, { timeout: 30_000 })

  after(async () => {
    await app.close()
  })

  it('serves the book as application/xml, with a signature escaped', async () => {
    // Sign through the real form route so the entry takes the real path.
    const page = await app.fetch(new Request('http://test/'))
    const cookie = page.headers.get('set-cookie')!.split(';')[0]!
    await app.fetch(
      new Request('http://test/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
        body: new URLSearchParams({ name: 'Åse & Co', message: 'Hello <world>' }),
      }),
    )

    const res = await app.fetch(new Request('http://test/feed.xml'))
    assert.equal(res.status, 200)
    assert.ok(res.headers.get('content-type'))
    assert.ok(res.headers.get('content-type')!.includes('application/xml'))
    assert.ok(res.headers.get('etag'))
    const xml = await res.text()
    assert.ok(xml.includes('Åse &amp; Co signed the book'))
    assert.ok(xml.includes('Hello &lt;world&gt;'))
    assert.ok(!xml.includes('<world>'))
  })

  it('thanks the person who signed, and nobody else', async () => {
    const visit = async (cookie?: string) => {
      const res = await app.fetch(new Request('http://test/', cookie ? { headers: { Cookie: cookie } } : {}))
      const set = res.headers.getSetCookie().find((c) => c.startsWith('stator_sid='))
      return { text: await res.text(), cookie: cookie ?? set!.split(';')[0]! }
    }
    const june = await visit()
    const ketil = await visit()
    await app.fetch(
      new Request('http://test/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: june.cookie },
        body: new URLSearchParams({ name: 'June', message: 'hello' }),
      }),
    )
    assert.match((await visit(june.cookie)).text, /Thanks for signing/)
    assert.doesNotMatch((await visit(ketil.cookie)).text, /Thanks for signing/)
  })
})

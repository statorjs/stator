// @env happy-dom
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { stubGlobal, waitFor } from './helpers/mocks.ts'

/**
 * What the dev inspector renders, read from its shadow root. The inspector is
 * bundled the way the dev server serves it (`/@stator/inspector.js`: one IIFE,
 * CSS inlined as text) and run once in this file's window; the module mounts
 * on load and keeps one widget per page.
 */

const here = dirname(fileURLToPath(import.meta.url))

/** The `/@stator/inspect` payload the Machines tab renders. */
const payload = {
  machines: [
    {
      name: 'Cart',
      lifecycle: 'session',
      persist: false,
      initial: 'idle',
      states: { idle: { on: {}, entry: false } },
      on: {},
      events: [],
      serverOnly: [],
      selectors: [],
      peers: ['Inventory'],
      reads: ['Inventory'],
      context: {},
    },
    {
      name: 'Inventory',
      lifecycle: 'shared',
      access: () => true,
      persist: false,
      initial: 'idle',
      states: { idle: { on: {}, entry: false } },
      on: {},
      events: [],
      serverOnly: [],
      selectors: [],
      peers: [],
      reads: [],
      context: {},
    },
  ],
  session: { Cart: null },
  app: {},
  routes: [{ urlPath: '/cart', methods: { GET: { kind: 'page', reads: ['Cart'] } } }],
}

let shadow: ShadowRoot

before(async () => {
  const result = await build({
    entryPoints: [resolve(here, '../src/client/inspector.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    write: false,
    loader: { '.css': 'text' },
    logLevel: 'silent',
  })
  localStorage.setItem('stator:inspector:open', 'true')
  localStorage.setItem('stator:inspector:tab', 'machines')
  localStorage.setItem('stator:inspector:machine', 'Cart')
  stubGlobal('fetch', async () => Response.json(payload))
  new Function(result.outputFiles[0]!.text)()
  shadow = document.querySelector('stator-inspector')!.shadowRoot!
})

describe('dev inspector', () => {
  it("labels a machine's peers as peers", async () => {
    const detail = await waitFor(() => {
      const el = shadow.querySelector('.stator-inspector-mdetail')
      assert.ok(el?.textContent?.includes('Cart'))
      return el as Element
    })
    const lines = Array.from(detail.querySelectorAll('.stator-inspector-accepts')).map((el) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    )
    assert.ok(
      lines.includes('peers Inventory'),
      `expected a "peers Inventory" line, got ${JSON.stringify(lines)}`,
    )
    assert.ok(!lines.some((l) => l.startsWith('reads ')))
  })

  /** The summary text of the newest wire row. */
  function newestRow(): string {
    const row = shadow.querySelector('.stator-inspector-body .stator-inspector-summary')
    return (row?.textContent ?? '').replace(/\s+/g, ' ').trim()
  }

  it('lists a refusal as its own row with the code', () => {
    window.dispatchEvent(
      new CustomEvent('stator:dispatch-refused', {
        detail: {
          machine: 'Cart',
          event: { type: 'CHECKOUT' },
          refusal: { code: 'empty', message: 'The cart is empty.' },
          timestamp: Date.now(),
        },
      }),
    )
    assert.match(newestRow(), /⊘ Cart CHECKOUT refused empty$/)
  })

  it('lists a bare refusal with no reason', () => {
    window.dispatchEvent(
      new CustomEvent('stator:dispatch-refused', {
        detail: { machine: 'Cart', event: { type: 'CHECKOUT' }, timestamp: Date.now() },
      }),
    )
    assert.match(newestRow(), /⊘ Cart CHECKOUT refused no reason$/)
  })
})

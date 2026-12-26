// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as clientApi from '../src/client/index.ts'
import { compile } from '../src/compiler/compile.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import * as templateApi from '../src/template/index.ts'
import type { HtmlFragment } from '../src/template/types.ts'
import { jsOf } from './helpers/js-of.ts'

const CLIENT = `<quantity-stepper>
  <button on:click={dec}>-</button>
  <span>{read(qty, (q) => q.lineTotal)}</span>
  <button on:click={inc}>+</button>
</quantity-stepper>

<script>
  const Qty = machine({ count: 1, unitPrice: 0 }, { on: { INC: (s) => { s.count++ }, DEC: (s) => { s.count = Math.max(1, s.count-1) } }, select: { lineTotal: (s) => s.unitPrice * s.count } })
  export class QuantityStepper extends StatorElement {
    static attrs = { unitPrice: Number }
    qty = use(Qty, () => ({ unitPrice: this.attrs.unitPrice }))
    inc() { this.qty.send('INC') }
    dec() { this.qty.send('DEC') }
  }
</script>`

function runModule(code: string, api: Record<string, unknown>): any {
  const body = code
    .replace(/^import .*$/gm, '')
    .replace(/^\s*export default /m, 'return ')
    .replace(/^\s*export /gm, '')
  const names = Object.keys(api)
  // eslint-disable-next-line no-new-func
  return new Function(...names, body)(...names.map((n) => api[n]))
}

describe('compiler: client component end-to-end (3b stage 6a)', () => {
  it('server shell renders with the seed attr; client module hydrates and is reactive', () => {
    const { serverCode, clientCode } = compile(CLIENT, {
      id: 'quantity-stepper.stator',
    })

    // 1. Render the server shell with a unit-price prop, inside a render context.
    const render = runModule(jsOf(serverCode), templateApi) as (p: any) => HtmlFragment
    const state = createRenderState('s1', 'GET /')
    const fragment = runInRender(state, () => render({ unitPrice: 98 }))
    const shell = fragment.html

    assert.ok(shell.includes('<quantity-stepper unit-price="98">'))
    assert.ok(shell.includes('<!--s0-->')) // the read() slot marker

    // 2. Register the client element (the generated module, minus its import).
    const body = jsOf(clientCode)
      .replace(/^import .*$/gm, '')
      .replace(/^\s*export /gm, '')
    const names = Object.keys(clientApi)
    // eslint-disable-next-line no-new-func
    new Function(...names, body)(...names.map((n) => (clientApi as any)[n]))

    // 3. Insert the server shell → the browser upgrades + connects the element.
    const holder = document.createElement('div')
    holder.innerHTML = shell
    document.body.appendChild(holder)
    const el = holder.querySelector('quantity-stepper')!
    const out = el.querySelector('span')!

    // Seed flowed server→client: lineTotal = unitPrice(98) * count(1) = 98.
    assert.equal(out.textContent, '98')

    // Reactive: inc → 196, dec → 98.
    const buttons = el.querySelectorAll('button')
    ;(buttons[1] as HTMLElement).click() // +  (inc)
    assert.equal(out.textContent, '196')
    ;(buttons[0] as HTMLElement).click() // -  (dec)
    assert.equal(out.textContent, '98')
  })
})

describe('server-rendered sections in island templates (the hydrate pattern)', () => {
  // Pinned as CONTRACT: island templates may contain server-evaluated
  // expressions — props-driven maps with nested JSX, even read() bindings.
  // The shell renders them per use; the class hydrates by querying.
  it('props-driven map with nested JSX lowers to nested html`` in the shell', () => {
    const src = `<opt-list>
  <div class="opts">{props.items.map((i) => <button class="opt" data-id={i}></button>)}</div>
</opt-list>
<script>
  export class OptList extends StatorElement {}
</script>`
    const r = compile(src, { id: 'opt-list.stator', kind: 'component' })
    assert.ok(
      r.serverCode.includes(
        'props.items.map((i) => html`<button class="opt" data-id="${i}"></button>`)',
      ),
    )
  })

  it('read() in an island template flows into the shell (live light-DOM binding)', () => {
    const src = `<live-note>
  <span class="n">{read(props.machine, (m) => m.count)}</span>
</live-note>
<script>
  export class LiveNote extends StatorElement {}
</script>`
    const r = compile(src, { id: 'live-note.stator', kind: 'component' })
    assert.ok(r.serverCode.includes('${read(props.machine, (m) => m.count)}'))
  })
})

describe('fragment arrays splice in html``', () => {
  it('a mapped list of fragments renders each item (not [object Object])', async () => {
    const { html } = await import('../src/template/html.ts')
    const { createRenderState, runInRender } = await import('../src/server/render-context.ts')
    const state = createRenderState('splice', 'GET /probe')
    const out = runInRender(state, () => {
      const items = ['a', 'b']
      return html`<div class="opts">${items.map((i) => html`<button data-id="${i}">x</button>`)}</div>`
    })
    assert.match(out.html, /<button[^>]*data-id="a">x<\/button><button[^>]*data-id="b">x<\/button>/)
    assert.ok(!out.html.includes('object Object'))
  })
})

describe('the url-scheme guard in an island', () => {
  // A link whose target is the island's own state, set from an attribute and
  // changed by an event.
  const LINK = `<profile-link>
  <a href={read(p, (s) => s.url)}>site</a>
  <img src={read(p, (s) => s.url)} />
  <span title={read(p, (s) => s.url)}>t</span>
  <button on:click={flip}>flip</button>
</profile-link>

<script>
  const P = machine({ url: '' }, { on: { SET: (s, e) => { s.url = e.url } }, select: { url: (s) => s.url } })
  export class ProfileLink extends StatorElement {
    static attrs = { url: String, href: String }
    p = use(P, () => ({ url: this.attrs.url }))
    flip() { this.p.send({ type: 'SET', url: this.getAttribute('data-next') }) }
  }
</script>`

  const mount = (props: Record<string, unknown>, next: string) => {
    const { serverCode, clientCode } = compile(LINK, { id: 'profile-link.stator' })
    const render = runModule(jsOf(serverCode), templateApi) as (p: any) => HtmlFragment
    const state = createRenderState('s1', 'GET /')
    const shell = runInRender(state, () => render(props)).html
    if (!customElements.get('profile-link')) {
      const body = jsOf(clientCode)
        .replace(/^import .*$/gm, '')
        .replace(/^\s*export /gm, '')
      const names = Object.keys(clientApi)
      // eslint-disable-next-line no-new-func
      new Function(...names, body)(...names.map((n) => (clientApi as any)[n]))
    }
    const holder = document.createElement('div')
    holder.innerHTML = shell
    holder.querySelector('profile-link')!.setAttribute('data-next', next)
    document.body.appendChild(holder)
    return { shell, el: holder.querySelector('profile-link')! }
  }

  it('empties a script url the island writes from its state, when it connects and on an event', () => {
    const { el } = mount({ url: 'javascript:alert(1)' }, 'JaVa\tscript:alert(2)')
    const a = el.querySelector('a')!
    assert.equal(a.getAttribute('href'), '')
    assert.equal(el.querySelector('img')!.getAttribute('src'), '')
    ;(el.querySelector('button') as HTMLElement).click()
    assert.equal(a.getAttribute('href'), '')
  })

  it('leaves an ordinary url, and the same text in an attribute that is not a url', () => {
    const { el } = mount({ url: 'javascript:alert(1)' }, '/people/ada')
    assert.equal(el.querySelector('span')!.getAttribute('title'), 'javascript:alert(1)')
    ;(el.querySelector('button') as HTMLElement).click()
    assert.equal(el.querySelector('a')!.getAttribute('href'), '/people/ada')
    assert.equal(el.querySelector('img')!.getAttribute('src'), '/people/ada')
  })

  it("empties a script url in the shell's own url attribute, and keeps it as data in another", () => {
    const { shell } = mount({ url: 'javascript:alert(1)', href: 'javascript:alert(0)' }, '/')
    assert.match(shell, /<profile-link url="javascript:alert\(1\)" href="">/)
  })
})

// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { compile } from '../src/compiler/compile.ts'
import { CompileError } from '../src/compiler/diagnostics.ts'
import { lowerTemplate } from '../src/compiler/lower.ts'
import { expandReadDirectives, notSourcesIn, propsIn } from '../src/compiler/read-directive.ts'
import { toVirtualCode } from '../src/compiler/virtual-code.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { html, ownContent, trustedMarkup } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import { applyPatches } from '../src/wire/apply.ts'
import { payload } from './helpers/payload.ts'

const FM =
  "const { colorway, row } = Stator.props<{}>()\nconst labels = { a: 'A' }\nconst fmt = (n: number) => String(n)\n"
const lower = (template: string): string => lowerTemplate(template, { frontmatter: FM })
const refusal = (template: string): string => {
  try {
    lower(template)
  } catch (e) {
    return (e as Error).message
  }
  return ''
}

describe('read: on an element', () => {
  it('read:text is the element’s own content', () => {
    assert.equal(
      lower('<td read:text={row.sku}></td>'),
      'html`<td ${ownContent(read(row, (row) => (row.sku)))}></td>`',
    )
  })

  it('takes a self-closed element', () => {
    assert.equal(
      lower('<td class="x" read:text={row.sku} />'),
      'html`<td class="x" ${ownContent(read(row, (row) => (row.sku)))}></td>`',
    )
  })

  it('read:<attribute> is that attribute', () => {
    assert.equal(
      lower('<a read:href={row.url} read:aria-label={row.title}></a>'),
      'html`<a href="${read(row, (row) => (row.url))}" aria-label="${read(row, (row) => (row.title))}"></a>`',
    )
  })

  it('read:html is the element’s content as markup', () => {
    assert.equal(
      lower('<div read:html={render(post.content)}></div>'),
      'html`<div ${ownContent(read(post, (post) => trustedMarkup(render(post.content))))}></div>`',
    )
  })

  it('finds the source through a call, and beside a frontmatter constant', () => {
    assert.match(lower('<b read:text={money(cart.total)}></b>'), /read\(cart, \(cart\) => /)
    assert.match(lower('<b read:text={labels[row.status]}></b>'), /read\(row, \(row\) => /)
  })

  it('takes a prop used whole, and a callback’s parameter used whole', () => {
    assert.match(
      lower('<div read:style={plateStyle(colorway)}></div>'),
      /style="\$\{read\(colorway, \(colorway\) => \(plateStyle\(colorway\)\)\)\}"/,
    )
    assert.match(
      lower('<ul>{each(lines, (line) => <li read:text={label(line)}></li>, { key })}</ul>'),
      /read\(line, \(line\) => \(label\(line\)\)\)/,
    )
  })

  it('inside a list, reads the row', () => {
    assert.match(
      lower(
        '<ul>{each(read(cart, (c) => c.lines), (line) => <li read:text={line.name}></li>, { key: (l) => l.sku })}</ul>',
      ),
      /\(line\) => html`<li \$\{ownContent\(read\(line, \(line\) => \(line\.name\)\)\)\}><\/li>`/,
    )
  })
})

describe('read: on a component', () => {
  it('sets the prop, whatever its name', () => {
    assert.equal(
      lower('<Plate read:colorway={line.colorway} read:text={line.name} />'),
      'html`${Plate({ colorway: read(line, (line) => (line.colorway)), text: read(line, (line) => (line.name)) })}`',
    )
  })
})

describe('read: refused', () => {
  const cases: Array<[string, RegExp]> = [
    ['<td read:text={row.qty * rates.usd}></td>', /cannot tell which of 'row' and 'rates'/],
    ['<td read:text={row.sku}>x</td>', /already has content/],
    ['<input read:text={row.sku} />', /<input> has no content/],
    ['<td read:text="hi"></td>', /takes an expression in braces/],
    ['<td read:text></td>', /needs a value/],
    ['<td read:text={fmt(3)}></td>', /found nothing to read from/],
    ['<td title="a" read:title={row.t}></td>', /both title and read:title/],
    ['<td read:text={row.a} read:html={row.b}></td>', /both read:text and read:html/],
    ['<td read:text={read(row, (r) => r.a)}></td>', /already makes a read/],
    ['<td read:text={cart.send({ type: "X" })}></td>', /describes an event/],
    ['<td class:list={[a]} read:class={row.c}></td>', /both class:list and read:class/],
  ]
  for (const [template, message] of cases) {
    it(template, () => assert.match(refusal(template), message))
  }

  it('says where, in the file', () => {
    const source =
      '---\nconst { row } = Stator.props<{}>()\n---\n<p>\n  <b read:text="x"></b>\n</p>\n'
    assert.throws(
      () => compile(source, { id: 'x.stator' }),
      (e) => e instanceof CompileError && e.loc?.line === 5 && e.loc.column === 6,
    )
  })

  it('leaves bind: the error it has been', () => {
    assert.match(refusal('<input bind:value={row.a} />'), /bind:value was removed in 2\.0/)
  })
})

describe('the names a frontmatter gives', () => {
  it('props are the names taken out of Stator.props()', () => {
    assert.deepEqual(
      [...propsIn('const { row, cart: c, ...rest } = Stator.props<{}>()\nconst { x } = other()')],
      ['row', 'c'],
    )
  })

  it('a constant, a function and a namespace import are never a source', () => {
    const names = notSourcesIn(
      "import * as fmt from './fmt.ts'\nimport { LABELS } from './l.ts'\nconst a = { b: 1 }\nfunction f() {}\nconst live = make()",
    )
    assert.deepEqual([...names].sort(), ['a', 'f', 'fmt'])
  })
})

describe('the expansion keeps positions', () => {
  it('maps the expression back to where it was written', () => {
    const template = '<p>\n  <b read:text={row.sku}></b>\n</p>'
    const out = expandReadDirectives(template)
    const at = out.code.indexOf('row.sku')
    assert.equal(out.toSource(at), template.indexOf('row.sku'))
    assert.equal(out.toSource(out.code.indexOf('read(row')), template.indexOf('read:text'))
  })

  it('is the template itself when there is no directive', () => {
    const template = '<p>{thread.title}</p>'
    assert.equal(expandReadDirectives(template).code, template)
  })

  it('gives the checker the read, mapped to the directive’s expression', () => {
    const source =
      '---\nconst { row } = Stator.props<{ row: { sku: string } }>()\n---\n<b read:text={row.sku}></b>\n'
    const { tsx } = toVirtualCode(source)
    const at = tsx.code.indexOf('(row.sku)') + 1
    assert.ok(tsx.code.includes('read:text={read(row, (row) => (row.sku))}'))
    const m = tsx.mappings.find((m) => at >= m.generatedOffset && at < m.generatedOffset + m.length)
    assert.ok(m)
    assert.equal(m.sourceOffset + (at - m.generatedOffset), source.indexOf('row.sku'))
  })
})

const Notes = defineMachine({
  name: 'NotesMachine',
  lifecycle: 'session',
  events: events({ NOTE: browserAllowed(payload<{ note: string }>()) }),
  context: { note: 'hi' },
  initial: 'idle',
  states: {
    idle: {
      on: {
        NOTE: (ctx, ev) => {
          ctx.note = ev.note
        },
      },
    },
  },
  selectors: { note: (ctx) => ctx.note },
})

describe('a read that is its element’s content', () => {
  async function setup() {
    const store = new MachineStore([Notes], new InMemoryStore())
    await store.bootSharedMachines()
    const runtime = new SessionRuntime('s1', store)
    await runtime.loadGraph([Notes])
    const notes = runtime.proxyFor('NotesMachine') as InstanceOf<typeof Notes>
    const state = createRenderState('s1', 'GET /')
    const note = (next: string) => {
      runtime.processEvent('NotesMachine', { type: 'NOTE', note: next })
      return recompute(state, 'NotesMachine', runtime)
    }
    return { notes, state, note }
  }

  it('is text on the element itself, with no element around it', async () => {
    const { notes, state, note } = await setup()
    const out = runInRender(
      state,
      () => html`<p class="a" ${ownContent(read(notes, (n) => n.note))}></p>`,
    ).html
    assert.match(out, /<p [^>]*data-slot="s0"[^>]*>hi<\/p>/)
    assert.doesNotMatch(out, /<span/)
    document.body.innerHTML = out
    applyPatches(note('a<b'))
    assert.equal(document.querySelector('p')?.textContent, 'a<b')
    assert.equal(document.querySelector('p')?.children.length, 0)
  })

  it('is markup inside the element, replaced when it changes', async () => {
    const { notes, state, note } = await setup()
    const out = runInRender(
      state,
      () =>
        html`<div ${ownContent(read(notes, (n) => trustedMarkup(`<em>${n.note}</em>`)))}></div>`,
    ).html
    document.body.innerHTML = out
    assert.equal(document.querySelector('div em')?.textContent, 'hi')
    const patches = note('yo')
    assert.deepEqual(
      patches.map((p) => p.op),
      ['html'],
    )
    applyPatches(patches)
    assert.equal(document.querySelector('div em')?.textContent, 'yo')
  })
})

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { type AmbientSource, toVirtualCode } from '../src/compiler/virtual-code.ts'

/**
 * Typecheck-level regression net for the language-server emit: run REAL tsc
 * over emitted virtual TSX, wired together like the editor wires them. This
 * is what catches ambient-typing regressions that string assertions can't —
 * e.g. `Stator.reads` bindings must be assignable to component props typed
 * with the template `InstanceOf` (they carry send/state/snapshot).
 *
 * Files land under tests/ so `@statorjs/stator/*` imports resolve through the
 * package's self-link.
 */

const here = dirname(fileURLToPath(import.meta.url))
const dir = resolve(here, '.tmp-vtsx-typecheck')

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

const CART_MACHINE = `
import { defineMachine } from '@statorjs/stator/machine'

type Events = { type: 'ADD'; productId: string }

export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: {} as Events,
  context: { items: [] as string[] },
  initial: 'idle',
  states: { idle: { on: { ADD: (ctx, ev) => { ctx.items.push(ev.productId) } } } },
  selectors: {
    itemCount: (ctx) => ctx.items.length,
  },
})
`

const LAYOUT = `---
import type { InstanceOf } from '@statorjs/stator/template'
import type CartMachine from './cart-machine.ts'

const { cart } = Stator.props<{ cart: InstanceOf<typeof CartMachine> }>()
---
<header>{read(cart, (c) => c.itemCount)}</header>
<main><children /></main>
`

const ROUTE_GOOD = `---
import CartMachine from './cart-machine.ts'
import CustomerLayout from './customer-layout.stator'

const [cart] = Stator.reads([CartMachine])
---
<CustomerLayout cart={cart}>
  <h1>hi</h1>
</CustomerLayout>
`

const ROUTE_BAD = `---
import CustomerLayout from './customer-layout.stator'
---
<CustomerLayout cart={{ notACart: true }}>
  <h1>hi</h1>
</CustomerLayout>
`

// Frontmatter is synchronous — its body compiles into a non-async render
// function, so a top-level `await` must be a TS error in the editor too (the
// emitter once placed the body at module scope, where top-level await is legal,
// silently diverging from runtime).
const COMPONENT_AWAIT = `---
const data = await Promise.resolve(1)
---
<p>{String(data)}</p>
`

// The HTMLAttributes<Tag> + attribute-spread pattern end to end: a component
// extends a native element's attributes and forwards the rest onto it via
// {...rest}. The typecheck path keeps the spread as native JSX, so tsc validates
// `rest` (HTMLAttributes<'button'>) against the <button> intrinsic — clean.
const BUTTON = `---
import type { HTMLAttributes } from '@statorjs/stator/template'

const { variant, ...rest } = Stator.props<HTMLAttributes<'button'> & { variant?: 'primary' | 'ghost' }>()
---
<button class={variant} {...rest}><children /></button>
`

// A spread whose type CONFLICTS with a known attribute (disabled: string, but a
// button's disabled is boolean) must still be a real error at the element —
// proving the spread is typechecked, not waved through.
const BUTTON_BAD = `---
const wrong = { disabled: 'yes' }
---
<button {...wrong}>x</button>
`

// A forwarding component: it reads a parent-forwarded on:click via
// Stator.forwarded and re-attaches it to a chosen inner element. Both the
// accessor (ambient-typed) and the directive placement must typecheck clean.
const FORWARD_BUTTON = `---
import type { HTMLAttributes } from '@statorjs/stator/template'
const { variant, ...rest } = Stator.props<HTMLAttributes<'button'> & { variant?: 'primary' }>()
const onClick = Stator.forwarded('on:click')
---
<button class={variant} on:click={onClick} {...rest}><children /></button>
`

// Stator.forwarded's argument is typed `on:${string}`, so a string that isn't an
// on: directive name (here, a missing namespace) is a real error.
const FORWARD_BAD = `---
const onClick = Stator.forwarded('click')
---
<button on:click={onClick}>go</button>
`

// Stator.response.headers is a real Headers instance at runtime
// (RouteResponseContext in server/routing.ts) — the ambient type must match
// it exactly, or wrong-but-type-safe code silently no-ops (bracket
// assignment on a real Headers object creates a stray own JS property its
// actual internal storage never sees, so `.set()`-shaped code typechecks
// and works while `headers['x'] = y`-shaped code typechecks and silently
// does nothing at runtime — confirmed the hard way: it broke a shipped
// redirect feature with no error anywhere).
const RESPONSE_HEADERS_GOOD = `---
Stator.response.status = 303
Stator.response.headers.set('Location', '/admin')
---
<p>redirecting</p>
`

const RESPONSE_HEADERS_BAD = `---
Stator.response.headers['Location'] = '/admin'
---
<p>redirecting</p>
`

// input[form=] lets a checkbox outside a <form>'s DOM subtree still submit
// with it — the standard way to avoid nesting one <form> inside another
// (a per-row control alongside a page-wide bulk-action form). button
// already had this; input didn't.
const INPUT_FORM_ATTR = `---
---
<form id="bulk-delete" method="post"></form>
<input type="checkbox" form="bulk-delete" />
`

// form[onsubmit=] is a plain native inline-handler attribute — distinct
// from the on:submit={...} Stator directive — useful for a no-hydration
// confirm() guard.
const FORM_ONSUBMIT_ATTR = `---
---
<form method="post" onsubmit="return confirm('Delete all logs?')"><button type="submit">Go</button></form>
`

// An island's template is its server shell. It sees the fence's bindings, the
// shell's open `props`, and the element class's members.
const ISLAND = (template: string) => `---
const limit: number = 3
---
<cart-panel>
${template}
</cart-panel>

<script>
  const Cart = machine({ count: 1 }, {
    on: { ADD: (s) => { s.count++ } },
    select: { label: (s) => 'Cart ' + s.count },
  })
  const Plain = machine({ open: false })
  export class CartPanel extends StatorElement {
    cart = use(Cart)
    plain = use(Plain)
    add() { this.cart.send('ADD') }
  }
</script>
`

const ISLAND_GOOD = ISLAND(`  <button on:click={add} title={read(cart, (c) => c.label, 'Cart')}>
    {read(cart, (c) => c.count, limit)} of {limit}
  </button>
  <p hidden={read(plain, (p) => p.open, false)}>{read(cart, (c) => c.state)}</p>
  <ul>
    {props.rows.map((row) => (
      <li title={row.name}>{row.cells.map(cell => <b>{cell.text}</b>)}</li>
    ))}
    {props.pairs.map(({ key, value }, i) => <li data-i={i}>{key}: {value}</li>)}
  </ul>
  <span>{read(props.machine, (m) => m.count)}</span>`)

const ISLAND_BAD_FALLBACK = ISLAND("  <p>{read(cart, (c) => c.count, 'none')}</p>")
const ISLAND_BAD_MEMBER = ISLAND('  <p>{read(basket, (c) => c.count)}</p>')
const ISLAND_BAD_SELECTOR = ISLAND('  <p>{read(cart, (c) => c.total)}</p>')
const ISLAND_BAD_PLAIN = ISLAND('  <p>{read(plain, (p) => p.closed)}</p>')
const ISLAND_BAD_FENCE = ISLAND('  <p>{limit.toUpperCase()}</p>')
// A callback over a typed value is TypeScript's to type, not waved through.
const ISLAND_BAD_TYPED_CALLBACK = ISLAND('  <p>{[1, 2].map((n) => n.toUpperCase())}</p>')

// An island that declares its shell's props: typed in the template, with the
// attrs on top; and `this.attrs` typed from `static attrs` in the script.
const TYPED_ISLAND = (template: string, method = '') => `---
type Row = { name: string; cells: string[] }
const { rows } = Stator.props<{ rows: Row[] }>()
---
<row-list>
${template}
</row-list>

<script>
  export class RowList extends StatorElement {
    static attrs = { unitPrice: Number, open: Boolean, when: (raw: string) => new Date(raw) }
    last?: Row
    ${method}
  }
</script>
`
const TYPED_ISLAND_GOOD = TYPED_ISLAND(
  `  <ul>{rows.map((r) => <li title={r.name}>{r.cells.map((c) => c.toUpperCase())}</li>)}</ul>
  <p>{props.rows.length} {String(props.unitPrice)}</p>`,
  `price(): number { return (this.attrs.unitPrice ?? 0) * 2 }
    isOpen(): boolean { return this.attrs.open }
    year(): number | undefined { return this.attrs.when?.getFullYear() }`,
)
const TYPED_ISLAND_BAD_ROW = TYPED_ISLAND('  <ul>{rows.map((r) => <li>{r.title}</li>)}</ul>')
const TYPED_ISLAND_BAD_PROP = TYPED_ISLAND('  <p>{props.colours}</p>')
const TYPED_ISLAND_BAD_ATTR = TYPED_ISLAND('  <p>x</p>', 'bad() { return this.attrs.price }')
const TYPED_ISLAND_BAD_ATTR_TYPE = TYPED_ISLAND(
  '  <p>x</p>',
  'bad(): number { return this.attrs.unitPrice }',
)

function emitAll(ambient: AmbientSource): Record<string, string> {
  const out = join(dir, ambient)
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'cart-machine.ts'), CART_MACHINE)
  const files: Record<string, string> = {}
  for (const [name, src] of [
    ['customer-layout', LAYOUT],
    ['route-good', ROUTE_GOOD],
    ['route-bad', ROUTE_BAD],
    ['component-await', COMPONENT_AWAIT],
    ['button', BUTTON],
    ['button-bad', BUTTON_BAD],
    ['forward-button', FORWARD_BUTTON],
    ['forward-bad', FORWARD_BAD],
    ['response-headers-good', RESPONSE_HEADERS_GOOD],
    ['response-headers-bad', RESPONSE_HEADERS_BAD],
    ['input-form-attr', INPUT_FORM_ATTR],
    ['form-onsubmit-attr', FORM_ONSUBMIT_ATTR],
    ['island-good', ISLAND_GOOD],
    ['island-bad-fallback', ISLAND_BAD_FALLBACK],
    ['island-bad-member', ISLAND_BAD_MEMBER],
    ['island-bad-selector', ISLAND_BAD_SELECTOR],
    ['island-bad-plain', ISLAND_BAD_PLAIN],
    ['island-bad-fence', ISLAND_BAD_FENCE],
    ['island-bad-typed-callback', ISLAND_BAD_TYPED_CALLBACK],
    ['typed-island-good', TYPED_ISLAND_GOOD],
    ['typed-island-bad-row', TYPED_ISLAND_BAD_ROW],
    ['typed-island-bad-prop', TYPED_ISLAND_BAD_PROP],
    ['typed-island-bad-attr', TYPED_ISLAND_BAD_ATTR],
    ['typed-island-bad-attr-type', TYPED_ISLAND_BAD_ATTR_TYPE],
  ] as const) {
    // The editor resolves `.stator` imports through the language plugin; here
    // tsc plays that role by resolving the emitted sibling `.tsx`.
    const code = toVirtualCode(src, { ambient }).tsx.code.replace(/\.stator'/g, "'")
    const file = join(out, `${name}.tsx`)
    writeFileSync(file, code)
    files[name] = file
  }
  return files
}

function diagnosticsFor(files: Record<string, string>): Map<string, string[]> {
  const program = ts.createProgram(Object.values(files), {
    strict: true,
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
  })
  const byFile = new Map<string, string[]>()
  for (const [name, file] of Object.entries(files)) {
    const source = program.getSourceFile(file)
    const diags = source ? program.getSemanticDiagnostics(source) : []
    byFile.set(
      name,
      diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')),
    )
  }
  return byFile
}

// Both ambient sources: `project` types the macros from this package's own
// `@statorjs/stator/editor`, `bundled` from the frozen inline shape. Today the
// two describe the same surface, so they must agree exactly.
const results = {
  bundled: diagnosticsFor(emitAll('bundled')),
  project: diagnosticsFor(emitAll('project')),
}

it('the project ambient and the frozen bundled ambient agree on every case', () => {
  assert.deepStrictEqual(results.project, results.bundled)
})

for (const ambient of ['bundled', 'project'] as const)
  describe(`virtual code under real tsc (the editor contract, ${ambient} ambient)`, () => {
    const diags = results[ambient]

    it('a Stator.reads binding is assignable to InstanceOf props — no false positives', () => {
      // Regression: the ambient once typed reads with the engine (selectors-only)
      // InstanceOf, making every binding "missing send, state, snapshot".
      assert.deepStrictEqual(diags.get('route-good'), [])
      assert.deepStrictEqual(diags.get('customer-layout'), [])
    })

    it('a wrong prop shape is a real error at the usage site', () => {
      const bad = diags.get('route-bad')!
      assert.ok(bad.length > 0)
      assert.match(bad.join('\n'), /notACart|not assignable/)
    })

    it('an island template typechecks clean: members, fence bindings, open props', () => {
      // Callbacks over the shell's untyped props (nested, destructured, bare
      // single parameter) are not implicit-any errors.
      assert.deepStrictEqual(diags.get('island-good'), [])
    })

    it('an island template reports what is wrong in it', () => {
      const of = (name: string): string => diags.get(name)!.join('\n')
      assert.match(
        of('island-bad-fallback'),
        /'string' is not assignable to parameter of type 'number'/,
      )
      assert.match(of('island-bad-member'), /Cannot find name 'basket'/)
      assert.match(of('island-bad-selector'), /Property 'total' does not exist/)
      // A machine with no declared selectors does not accept every property.
      assert.match(of('island-bad-plain'), /Property 'closed' does not exist/)
      assert.match(of('island-bad-fence'), /Property 'toUpperCase' does not exist on type 'number'/)
      assert.match(
        of('island-bad-typed-callback'),
        /Property 'toUpperCase' does not exist on type 'number'/,
      )
    })

    it('an island with declared shell props and static attrs typechecks clean', () => {
      assert.deepStrictEqual(diags.get('typed-island-good'), [])
    })

    it('declared shell props are checked in the template; this.attrs in the script', () => {
      const of = (name: string): string => diags.get(name)!.join('\n')
      assert.match(of('typed-island-bad-row'), /Property 'title' does not exist on type 'Row'/)
      assert.match(of('typed-island-bad-prop'), /Property 'colours' does not exist/)
      assert.match(of('typed-island-bad-attr'), /Property 'price' does not exist/)
      // An absent attribute reads as undefined.
      assert.match(
        of('typed-island-bad-attr-type'),
        /'number \| undefined' is not assignable to type 'number'/,
      )
    })

    it('a component forwards {...rest} onto a native element and typechecks clean', () => {
      assert.deepStrictEqual(diags.get('button'), [])
    })

    it('a spread whose type conflicts with a known attribute is a real error', () => {
      const bad = diags.get('button-bad')!
      assert.ok(bad.length > 0)
      assert.match(bad.join('\n'), /disabled|not assignable/)
    })

    it('a forwarding component (Stator.forwarded + on:click on an inner element) typechecks clean', () => {
      assert.deepStrictEqual(diags.get('forward-button'), [])
    })

    it("Stator.forwarded rejects a string that isn't an on: directive name", () => {
      const bad = diags.get('forward-bad')!
      assert.ok(bad.length > 0)
      assert.match(bad.join('\n'), /on:|not assignable/)
    })

    it('Stator.response.headers.set(...) typechecks clean — the real Headers API', () => {
      assert.deepStrictEqual(diags.get('response-headers-good'), [])
    })

    it('Stator.response.headers[...] = ... is a real type error, not a silent runtime no-op', () => {
      const bad = diags.get('response-headers-bad')!
      assert.ok(bad.length > 0)
    })

    it('input[form=] typechecks clean — associates it with a <form> outside its DOM subtree', () => {
      assert.deepStrictEqual(diags.get('input-form-attr'), [])
    })

    it('form[onsubmit=] typechecks clean — a native inline-handler attribute, distinct from on:submit', () => {
      assert.deepStrictEqual(diags.get('form-onsubmit-attr'), [])
    })

    it('a top-level await in frontmatter is a TS error (sync-frontmatter contract)', () => {
      // The body compiles into a non-async render function, so `await` there is
      // TS1308 — surfaced in-editor, matching the runtime. A regression that moved
      // the body back to module scope would make this pass silently.
      const awaited = diags.get('component-await')!
      assert.match(
        awaited.join('\n'),
        /'await' expressions are only allowed within async functions/,
      )
    })
  })

// `Stator.machines` is the 3.1 name for `Stator.reads`. It exists only in the
// project ambient (this release's `StatorMacros`); the frozen bundled shape
// describes releases that had only `reads`, so there it is an unknown macro,
// which is right for those projects. `Stator.reads` stays, marked deprecated.
describe('virtual code under real tsc: Stator.machines and the deprecated Stator.reads', () => {
  const ROUTE_MACHINES = ROUTE_GOOD.replace('Stator.reads(', 'Stator.machines(')
  const emit = (ambient: AmbientSource) => {
    const out = join(dir, `machines-${ambient}`)
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'cart-machine.ts'), CART_MACHINE)
    const files: Record<string, string> = {}
    for (const [name, src] of [
      ['customer-layout', LAYOUT],
      ['route-machines', ROUTE_MACHINES],
      ['route-reads', ROUTE_GOOD],
    ] as const) {
      const file = join(out, `${name}.tsx`)
      writeFileSync(file, toVirtualCode(src, { ambient }).tsx.code.replace(/\.stator'/g, "'"))
      files[name] = file
    }
    return files
  }

  it('the project ambient types Stator.machines exactly as Stator.reads', () => {
    const diags = diagnosticsFor(emit('project'))
    assert.deepStrictEqual(diags.get('route-machines'), [])
    assert.deepStrictEqual(diags.get('route-reads'), [])
  })

  it('the frozen bundled ambient does not know Stator.machines', () => {
    const diags = diagnosticsFor(emit('bundled'))
    assert.match(diags.get('route-machines')!.join('\n'), /Property 'machines' does not exist/)
    assert.deepStrictEqual(diags.get('route-reads'), [])
  })

  it('the project ambient marks Stator.reads deprecated, naming Stator.machines', () => {
    const files = emit('project')
    const program = ts.createProgram(Object.values(files), {
      strict: true,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      skipLibCheck: true,
    })
    const checker = program.getTypeChecker()
    const tagsOf = (file: string, member: string) => {
      const sf = program.getSourceFile(file)!
      let found: ts.JSDocTagInfo[] | undefined
      const visit = (n: ts.Node): void => {
        if (
          ts.isPropertyAccessExpression(n) &&
          ts.isIdentifier(n.expression) &&
          n.expression.text === 'Stator' &&
          n.name.text === member
        ) {
          found = checker.getSymbolAtLocation(n.name)?.getJsDocTags(checker)
        }
        ts.forEachChild(n, visit)
      }
      visit(sf)
      assert.ok(found, `no Stator.${member} in ${file}`)
      return found
    }
    const deprecated = tagsOf(files['route-reads']!, 'reads').find((t) => t.name === 'deprecated')
    assert.ok(deprecated)
    assert.match(ts.displayPartsToString(deprecated.text), /Renamed Stator\.machines/)
    assert.equal(
      tagsOf(files['route-machines']!, 'machines').some((t) => t.name === 'deprecated'),
      false,
    )
  })
})

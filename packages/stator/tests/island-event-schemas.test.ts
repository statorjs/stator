import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { bundleIslands } from '../src/build/islands.ts'
import { stripEventMaps } from '../src/build/machines.ts'

/**
 * An island's bundle carries no event schema and no validator unless the
 * island's own code uses a schema as a value. A machine an island addresses
 * is a name; a machine it runs has the argument of its `events()` call taken
 * out, and the bundler drops the validator nothing else uses. Checked with
 * Valibot, since a real library's tree-shaking is the thing under test.
 *
 * Each schema carries a marker in a message, so "the schema reached the
 * bundle" is a string search; "Valibot reached the bundle" is its vendor name.
 */

const here = dirname(fileURLToPath(import.meta.url))
const base = resolve(here, 'fixtures/.tmp-island-event-schemas')
after(() => rmSync(base, { recursive: true, force: true }))

const machine = (
  head: string,
  map: string,
) => `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
${head}
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events(${map}),
  context: { n: 0, marker: 'MACHINEBODY' },
  initial: 'idle',
  states: { idle: { on: { ADD: (ctx, ev) => { ctx.n += ev.by } } } },
  selectors: { n: (ctx) => ctx.n },
})
`
const INLINE = machine(
  '',
  "{ ADD: browserAllowed(v.object({ by: v.pipe(v.number(), v.minValue(1, 'INLINEMARKER')) })) }",
)
const island = (script: string, body: string) =>
  `<x-panel><button type="button" on:click={go}>go</button></x-panel>\n\n<script>\n${script}\n  export class XPanel extends StatorElement {\n${body}\n  }\n</script>\n`
const RUNS = island(
  "  import Cart from '../lib/cart.ts'",
  "    cart = use(Cart)\n    go() { this.cart.send({ type: 'ADD', by: 1 }) }",
)

let n = 0
async function bundle(files: Record<string, string>): Promise<string> {
  const root = join(base, `app-${n++}`)
  for (const [path, text] of Object.entries({
    'package.json': JSON.stringify({ name: 'probe', type: 'module' }),
    ...files,
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  mkdirSync(join(root, 'machines'), { recursive: true })
  const result = await bundleIslands({
    root,
    machinesDir: join(root, 'machines'),
    entries: [{ rel: 'templates/x-panel.stator', file: join(root, 'templates/x-panel.stator') }],
  })
  return result.assets.map((a) => String(a.source)).join('\n')
}
const shipped = (js: string) => ({
  machine: js.includes('MACHINEBODY'),
  schema: /[A-Z]+MARKER/.exec(js)?.[0] ?? false,
  valibot: js.includes('valibot'),
})

describe('an island bundle and event schemas', () => {
  it('ships neither schema nor validator for a machine it only dispatches to', async () => {
    const js = await bundle({
      'machines/cart.ts': INLINE,
      'templates/x-panel.stator': island(
        "  import Cart from '../machines/cart.ts'",
        "    go() { void dispatch(Cart, { type: 'ADD', by: 1 }) }",
      ),
    })
    assert.deepStrictEqual(shipped(js), { machine: false, schema: false, valibot: false })
  })

  it('ships the machine it runs without its schemas or the validator', async () => {
    const js = await bundle({ 'lib/cart.ts': INLINE, 'templates/x-panel.stator': RUNS })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: false, valibot: false })
  })

  it('drops a schema declared outside the map when only the map used it', async () => {
    const js = await bundle({
      'lib/cart.ts': machine(
        "const Add = v.object({ by: v.pipe(v.number(), v.minValue(1, 'HOISTEDMARKER')) })",
        '{ ADD: Add }',
      ),
      'templates/x-panel.stator': RUNS,
    })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: false, valibot: false })
  })

  it('drops the map when the events() call is hoisted and named', async () => {
    const js = await bundle({
      'lib/cart.ts': `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
const CartEvents = events({ ADD: browserAllowed(v.object({ by: v.pipe(v.number(), v.minValue(1, 'NAMEDMARKER')) })) })
export type CartEvent = typeof CartEvents
export default defineMachine({
  name: 'CartMachine', lifecycle: 'session', events: CartEvents,
  context: { n: 0, marker: 'MACHINEBODY' }, initial: 'idle',
  states: { idle: { on: { ADD: (ctx, ev) => { ctx.n += ev.by } } } },
})
`,
      'templates/x-panel.stator': RUNS,
    })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: false, valibot: false })
  })

  it('keeps a schema, and the validator, that the island imports from a shared module', async () => {
    const js = await bundle({
      'lib/rules.ts':
        "import * as v from 'valibot'\nexport const Add = v.object({ by: v.pipe(v.number(), v.minValue(1, 'SHAREDMARKER')) })\n",
      'lib/cart.ts': machine("import { Add } from './rules.ts'", '{ ADD: Add }'),
      'templates/x-panel.stator': island(
        "  import * as v from 'valibot'\n  import Cart from '../lib/cart.ts'\n  import { Add } from '../lib/rules.ts'",
        "    cart = use(Cart)\n    go() { if (v.safeParse(Add, { by: 1 }).success) this.cart.send({ type: 'ADD', by: 1 }) }",
      ),
    })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: 'SHAREDMARKER', valibot: true })
  })

  it('keeps a schema the island imports by name from the machine module, and still drops the map', async () => {
    const js = await bundle({
      'lib/cart.ts': machine(
        "export const Add = v.object({ by: v.pipe(v.number(), v.minValue(1, 'EXPORTEDMARKER')) })",
        "{ ADD: Add, NOTE: v.object({ text: v.pipe(v.string(), v.minLength(1, 'INLINEONLY')) }) }",
      ),
      'templates/x-panel.stator': island(
        "  import * as v from 'valibot'\n  import Cart, { Add } from '../lib/cart.ts'",
        "    cart = use(Cart)\n    go() { if (v.safeParse(Add, { by: 1 }).success) this.cart.send({ type: 'ADD', by: 1 }) }",
      ),
    })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: 'EXPORTEDMARKER', valibot: true })
    assert.equal(js.includes('INLINEONLY'), false)
  })

  it('strips a machine that comes from a package the same way', async () => {
    const js = await bundle({
      'node_modules/@acme/cart/package.json': JSON.stringify({
        name: '@acme/cart',
        version: '1.0.0',
        type: 'module',
        exports: { '.': './index.js' },
      }),
      'node_modules/@acme/cart/index.js': `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'
export default defineMachine({
  name: 'CartMachine', lifecycle: 'session',
  events: events({ ADD: browserAllowed(v.object({ by: v.pipe(v.number(), v.minValue(1, 'PACKAGEMARKER')) })) }),
  context: { n: 0, marker: 'MACHINEBODY' }, initial: 'idle',
  states: { idle: { on: { ADD: (ctx, ev) => { ctx.n += ev.by } } } },
})
`,
      'templates/x-panel.stator': island(
        "  import Cart from '@acme/cart'",
        "    cart = use(Cart)\n    go() { this.cart.send({ type: 'ADD', by: 1 }) }",
      ),
    })
    assert.deepStrictEqual(shipped(js), { machine: true, schema: false, valibot: false })
  })

  it('refuses a read of Machine.events, at its line', async () => {
    await assert.rejects(
      bundle({
        'machines/cart.ts': INLINE,
        'templates/x-panel.stator': island(
          "  import Cart from '../machines/cart.ts'",
          "    go() { void dispatch(Cart, { type: 'ADD', by: 1 })\n      console.log(Cart.events) }",
        ),
      }),
      /templates\/x-panel\.stator:7 reads `\.events` of the machine imported from "\.\.\/machines\/cart\.ts"\. An island's bundle carries no event schemas/,
    )
  })
})

describe('stripEventMaps', () => {
  const strip = (text: string) => stripEventMaps(text, '/app/machines/m.ts')
  const head = "import { defineMachine, events } from '@statorjs/stator/machine'\n"

  it('takes out the argument and nothing else', () => {
    assert.equal(
      strip(`${head}const E = events({ ADD: v.object({ by: v.number() }), X: null })\n`),
      `${head}const E = events()\n`,
    )
  })

  it('keeps every later line on its line', () => {
    const text = `${head}const E = events({\n  ADD: null, // why\n  X: null,\n})\nconst after = 1\n`
    const out = strip(text)
    assert.equal(out, `${head}const E = events(\n\n\n)\nconst after = 1\n`)
    assert.equal(out.split('\n').length, text.split('\n').length)
  })

  it('follows an alias and a namespace', () => {
    assert.equal(
      strip(
        "import { events as declare } from '@statorjs/stator/machine'\nconst E = declare({ A: null })\n",
      ),
      "import { events as declare } from '@statorjs/stator/machine'\nconst E = declare()\n",
    )
    assert.equal(
      strip("import * as m from '@statorjs/stator/machine'\nconst E = m.events({ A: null })\n"),
      "import * as m from '@statorjs/stator/machine'\nconst E = m.events()\n",
    )
  })

  it('marks as pure the calls that build a schema the map refers to, and the ones those refer to', () => {
    assert.equal(
      strip(
        `${head}const Id = v.string()\nconst Add = v.object({ id: Id, by: v.pipe(v.number(), v.minValue(1)) })\n` +
          'const other = setup()\nconst E = events({ ADD: Add })\n',
      ),
      `${head}const Id = /* @__PURE__ */ v.string()\n` +
        'const Add = /* @__PURE__ */ v.object({ id: Id, by: /* @__PURE__ */ v.pipe(/* @__PURE__ */ v.number(), /* @__PURE__ */ v.minValue(1)) })\n' +
        'const other = setup()\nconst E = events()\n',
    )
  })

  it('leaves alone a function that is only named events', () => {
    const own = 'const events = (x: object) => x\nconst E = events({ A: null })\n'
    assert.equal(strip(own), own)
    const other = "import { events } from 'node:events'\nconst E = events({ A: null })\n"
    assert.equal(strip(other), other)
    const typeOnly =
      "import type { events } from '@statorjs/stator/machine'\ndeclare const e: typeof events\n"
    assert.equal(strip(typeOnly), typeOnly)
  })

  it('leaves a call with no argument, and a file with no call, as they are', () => {
    const empty = `${head}const E = events()\n`
    assert.equal(strip(empty), empty)
    assert.equal(strip(head), head)
  })
})

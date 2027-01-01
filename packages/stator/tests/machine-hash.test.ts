import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { hashMachines } from '../src/server/machine-hash.ts'

/**
 * The per-machine code hash: moves exactly when code that can execute as part
 * of the machine changes — in the machine file or in any module it reaches —
 * and for nothing else. Each case below is one row of the spec's contract.
 */

let root = ''
const machinesDir = () => join(root, 'machines')
const write = async (rel: string, content: string) => {
  await mkdir(join(root, rel, '..'), { recursive: true })
  await writeFile(join(root, rel), content)
}

const LIB = `
export const MAX = 3
export function within(n: number): boolean { return n < MAX }
export function unused(): string { return 'nobody imports me' }
`
const CART = (guard = 'within(ctx.items.length)', defaultItems = '[]') => `
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { within } from '../lib/rules.ts'
// A comment the hash must ignore.
export default defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({ ADD: browserAllowed() }),
  context: { items: ${defaultItems} as string[] },
  initial: 'idle',
  states: { idle: { on: { ADD: { when: (ctx) => ${guard}, do: (ctx) => { ctx.items.push('x') } } } } },
})
`
const AUDIT = (marker = 'a') => `
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import Cart from './cart.ts'
export default defineMachine({
  name: 'AuditMachine',
  lifecycle: 'shared',
  access: () => true,
  events: events({ NOTE: browserAllowed() }),
  context: { marker: '${marker}', watches: Cart.name },
  initial: 'ready',
  states: { ready: {} },
})
`

const hashAll = async () =>
  hashMachines([join(machinesDir(), 'cart.ts'), join(machinesDir(), 'audit.ts')], {
    machinesDir: machinesDir(),
  })
const cartHash = async () => (await hashAll()).get(join(machinesDir(), 'cart.ts'))!

before(async () => {
  // realpath: esbuild reports real paths (macOS /var → /private/var) and so does `inputs`.
  root = realpathSync(await mkdtemp(join(tmpdir(), 'stator-hash-')))
  await write('lib/rules.ts', LIB)
  await write('machines/cart.ts', CART())
  await write('machines/audit.ts', AUDIT())
})
after(() => rm(root, { recursive: true, force: true }))

describe('machine code hash', () => {
  it('is deterministic for unchanged code', async () => {
    const a = await cartHash()
    const b = await cartHash()
    assert.match(a.hash, /^[0-9a-f]{64}$/)
    assert.equal(b.hash, a.hash)
  })

  it('ignores comments and whitespace', async () => {
    const before = (await cartHash()).hash
    await write(
      'machines/cart.ts',
      `// new header comment\n\n${CART().replace('  name:', '    name:')}`,
    )
    assert.equal((await cartHash()).hash, before)
    await write('machines/cart.ts', CART())
  })

  it('changes when a guard body changes', async () => {
    const before = (await cartHash()).hash
    await write('machines/cart.ts', CART('ctx.items.length < 5'))
    assert.notEqual((await cartHash()).hash, before)
    await write('machines/cart.ts', CART())
  })

  it('changes when a context default changes', async () => {
    const before = (await cartHash()).hash
    await write('machines/cart.ts', CART(undefined, "['seeded']"))
    assert.notEqual((await cartHash()).hash, before)
    await write('machines/cart.ts', CART())
  })

  it('changes when a USED export of an imported module changes', async () => {
    const before = (await cartHash()).hash
    await write('lib/rules.ts', LIB.replace('MAX = 3', 'MAX = 4'))
    assert.notEqual((await cartHash()).hash, before)
    await write('lib/rules.ts', LIB)
  })

  it('does not change when an UNUSED export of an imported module changes', async () => {
    const before = (await cartHash()).hash
    await write('lib/rules.ts', LIB.replace("'nobody imports me'", "'still nobody'"))
    assert.equal((await cartHash()).hash, before)
    await write('lib/rules.ts', LIB)
  })

  it('changes when a sibling machine it imports changes (siblings are part of the closure)', async () => {
    const all = await hashAll()
    const auditBefore = all.get(join(machinesDir(), 'audit.ts'))!.hash
    const cartBefore = all.get(join(machinesDir(), 'cart.ts'))!.hash
    await write('machines/cart.ts', CART('ctx.items.length < 9'))
    const after = await hashAll()
    assert.notEqual(after.get(join(machinesDir(), 'cart.ts'))!.hash, cartBefore)
    // Audit imports Cart for identity only, but a sibling import may also carry
    // values (a default mirrored into context) — so the importer resets too.
    assert.notEqual(after.get(join(machinesDir(), 'audit.ts'))!.hash, auditBefore)
    await write('machines/cart.ts', CART())
  })

  it('reports the bundled inputs — the machine, its app modules and siblings, not packages', async () => {
    const all = await hashAll()
    const cart = all.get(join(machinesDir(), 'cart.ts'))!
    assert.ok(cart.inputs.includes(join(machinesDir(), 'cart.ts')))
    assert.ok(cart.inputs.includes(join(root, 'lib/rules.ts')))
    const audit = all.get(join(machinesDir(), 'audit.ts'))!
    assert.ok(audit.inputs.includes(join(machinesDir(), 'cart.ts')))
    assert.equal(
      audit.inputs.some((p) => p.includes('node_modules')),
      false,
    )
  })

  it('lists an imported module even when its only used export is an inlined constant', async () => {
    await write('lib/step.ts', 'export const STEP = 1\n')
    await write(
      'machines/stepper.ts',
      `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { STEP } from '../lib/step.ts'
export default defineMachine({ name: 'Stepper', context: { n: 0 }, initial: 'idle', states: { idle: { on: { ADD: (ctx: { n: number }) => { ctx.n += STEP } } } } })
`,
    )
    const res = await hashMachines([join(machinesDir(), 'stepper.ts')], {
      machinesDir: machinesDir(),
    })
    const entry = res.get(join(machinesDir(), 'stepper.ts'))!
    assert.ok(entry.inputs.includes(join(root, 'lib/step.ts')))
    await write('lib/step.ts', 'export const STEP = 2\n')
    assert.notEqual(
      (await hashMachines([join(machinesDir(), 'stepper.ts')], { machinesDir: machinesDir() })).get(
        join(machinesDir(), 'stepper.ts'),
      )!.hash,
      entry.hash,
    )
    await rm(join(machinesDir(), 'stepper.ts'))
  })

  it('throws, naming the machine, when a closure cannot be bundled', async () => {
    await write(
      'machines/broken.ts',
      `import { nope } from '../lib/missing.ts'\nexport default nope`,
    )
    await assert.rejects(
      hashMachines([join(machinesDir(), 'broken.ts')], { machinesDir: machinesDir() }),
      /cannot hash machine closure[\s\S]*missing\.ts/,
    )
    await rm(join(machinesDir(), 'broken.ts'))
  })
})

/**
 * Packages: never bundled, but their installed versions are hash inputs for the
 * machines that reach them. A chart re-exported from a package bundles to one
 * line of re-export, so without this a package bump that rewrote its guards
 * would never reset its sessions.
 */
describe('machine code hash: packages', () => {
  const pkg = async (name: string, version: string, body = 'export const LIMIT = 3\n') => {
    await write(
      `node_modules/${name}/package.json`,
      JSON.stringify({ name, version, type: 'module', main: 'index.js' }),
    )
    await write(`node_modules/${name}/index.js`, body)
  }
  const PKG_MACHINE = `
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { LIMIT } from '@acme/rules'
export default defineMachine({ name: 'Pkg', context: { n: 0 }, initial: 'idle', states: { idle: { on: { ADD: { when: (ctx: { n: number }) => ctx.n < LIMIT, do: (ctx: { n: number }) => { ctx.n++ } } } } } })
`
  const file = () => join(machinesDir(), 'pkg.ts')
  const one = async () =>
    (await hashMachines([file()], { machinesDir: machinesDir() })).get(file())!

  before(async () => {
    await pkg('@acme/rules', '1.0.0')
    await pkg('@acme/other', '1.0.0')
    await write('machines/pkg.ts', PKG_MACHINE)
  })
  after(async () => {
    await rm(join(root, 'node_modules'), { recursive: true, force: true })
    await rm(file(), { force: true })
  })

  it('reports the packages a machine reaches, by name@version, and keeps them out of inputs', async () => {
    const res = await one()
    assert.deepStrictEqual(res.packages, ['@acme/rules@1.0.0'])
    assert.equal(
      res.inputs.some((p) => p.includes('node_modules')),
      false,
    )
  })

  it("changes when an imported package's version changes", async () => {
    const before = (await one()).hash
    await pkg('@acme/rules', '1.1.0')
    const after = await one()
    assert.deepStrictEqual(after.packages, ['@acme/rules@1.1.0'])
    assert.notEqual(after.hash, before)
    await pkg('@acme/rules', '1.0.0')
    assert.equal((await one()).hash, before)
  })

  it('does not change when a package it does not reach changes', async () => {
    const before = (await one()).hash
    await pkg('@acme/other', '9.9.9')
    assert.equal((await one()).hash, before)
  })

  it("does not change when a package's code changes without a version bump (the version is the boundary)", async () => {
    const before = (await one()).hash
    await pkg('@acme/rules', '1.0.0', 'export const LIMIT = 99\n')
    assert.equal((await one()).hash, before)
    await pkg('@acme/rules', '1.0.0')
  })

  it('leaves a machine that reaches no package with a package-free digest', async () => {
    const cart = await cartHash()
    assert.deepStrictEqual(cart.packages, [])
  })

  it('bundles a bare specifier that resolves to app code through tsconfig paths', async () => {
    await write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { baseUrl: '.', paths: { '#rules': ['./lib/rules.ts'] } },
      }),
    )
    await write(
      'machines/aliased.ts',
      `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { within } from '#rules'
export default defineMachine({ name: 'Aliased', context: { n: 0 }, initial: 'idle', states: { idle: { on: { ADD: { when: (ctx: { n: number }) => within(ctx.n) } } } } })
`,
    )
    const aliased = () => join(machinesDir(), 'aliased.ts')
    const hashIt = async () =>
      (await hashMachines([aliased()], { machinesDir: machinesDir() })).get(aliased())!
    const before = await hashIt()
    assert.ok(before.inputs.includes(join(root, 'lib/rules.ts')))
    assert.deepStrictEqual(before.packages, [])
    await write('lib/rules.ts', LIB.replace('MAX = 3', 'MAX = 4'))
    assert.notEqual((await hashIt()).hash, before.hash)
    await write('lib/rules.ts', LIB)
    await rm(aliased())
    await rm(join(root, 'tsconfig.json'))
  })

  it('externalizes a package that is not installed without failing the hash', async () => {
    await write(
      'machines/missing-pkg.ts',
      `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import { x } from 'not-installed-anywhere'
export default defineMachine({ name: 'Missing', context: { x }, initial: 'idle', states: { idle: {} } })
`,
    )
    const f = join(machinesDir(), 'missing-pkg.ts')
    const res = (await hashMachines([f], { machinesDir: machinesDir() })).get(f)!
    assert.match(res.hash, /^[0-9a-f]{64}$/)
    assert.deepStrictEqual(res.packages, [])
    await rm(f)
  })

  it('measures for node24: an import attribute stays in the bundle and is part of the hash', async () => {
    // A `node20` target stripped `with { type: 'json' }` from the output, so
    // these two machines hashed the same. At `node24` the attribute is kept.
    const machine = (
      attr: string,
    ) => `import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import data from 'not-installed-json'${attr}
export default defineMachine({ name: 'Attr', context: { data }, initial: 'idle', states: { idle: {} } })
`
    const f = join(machinesDir(), 'attr.ts')
    await write('machines/attr.ts', machine(''))
    const without = (await hashMachines([f], { machinesDir: machinesDir() })).get(f)!.hash
    await write('machines/attr.ts', machine(" with { type: 'json' }"))
    const withAttr = (await hashMachines([f], { machinesDir: machinesDir() })).get(f)!.hash
    assert.notEqual(withAttr, without)
    await rm(f)
  })
})

/**
 * Event schemas. A schema edit resets the machine's sessions, as an edit to a
 * guard does. A validator's release short of a major does not: a package the
 * machine reaches only through its `events()` map counts by its major.
 */
describe('machine code hash: event schemas', () => {
  const vali = async (version: string) => {
    await write(
      'node_modules/vali/package.json',
      JSON.stringify({ name: 'vali', version, type: 'module', main: 'index.js' }),
    )
    await write(
      'node_modules/vali/index.js',
      'export const object = (s) => s\nexport const number = () => 1\nexport const string = () => 2\nexport const is = () => true\n',
    )
  }
  const MACHINE = (events: string, opts: { head?: string; guard?: string } = {}) => `
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'vali'
${opts.head ?? ''}
export default defineMachine({
  name: 'Schemas',
  lifecycle: 'session',
  events: ${events},
  context: { n: 0 },
  initial: 'idle',
  states: { idle: { on: { ADD: { when: ${opts.guard ?? '() => true'}, do: (ctx) => { ctx.n++ } } } } },
})
`
  const INLINE = (field = 'v.number()') => MACHINE(`events({ ADD: v.object({ by: ${field} }) })`)
  const file = () => join(machinesDir(), 'schemas.ts')
  const one = async () =>
    (await hashMachines([file()], { machinesDir: machinesDir() })).get(file())!
  const hashAt = async (version: string) => {
    await vali(version)
    return (await one()).hash
  }

  before(() => vali('1.0.0'))
  after(async () => {
    await rm(join(root, 'node_modules'), { recursive: true, force: true })
    await rm(file(), { force: true })
    await rm(join(root, 'lib/schemas.ts'), { force: true })
  })

  it('moves when a schema in the map is edited', async () => {
    await write('machines/schemas.ts', INLINE())
    const before = (await one()).hash
    await write('machines/schemas.ts', INLINE('v.string()'))
    assert.notEqual((await one()).hash, before)
  })

  it('moves when a schema kept in a shared local file is edited', async () => {
    const SHARED = (field: string) =>
      `import * as v from 'vali'\nexport const Add = v.object({ by: ${field} })\n`
    await write('lib/schemas.ts', SHARED('v.number()'))
    await write(
      'machines/schemas.ts',
      MACHINE('events({ ADD: Add })', { head: "import { Add } from '../lib/schemas.ts'" }),
    )
    const before = (await one()).hash
    await write('lib/schemas.ts', SHARED('v.string()'))
    assert.notEqual((await one()).hash, before)
  })

  it('counts a validator reached only through the map by its major: a patch or minor does not move the hash, a major does', async () => {
    await write('machines/schemas.ts', INLINE())
    await vali('1.0.0')
    const at100 = await one()
    assert.deepStrictEqual(at100.packages, ['vali@1'])
    assert.equal(await hashAt('1.0.1'), at100.hash)
    assert.equal(await hashAt('1.7.0'), at100.hash)
    assert.notEqual(await hashAt('2.0.0'), at100.hash)
    assert.deepStrictEqual((await one()).packages, ['vali@2'])
  })

  it('counts a 0.x validator by its minor, where a breaking change goes', async () => {
    await write('machines/schemas.ts', INLINE())
    const at041 = await hashAt('0.4.1')
    assert.deepStrictEqual((await one()).packages, ['vali@0.4'])
    assert.equal(await hashAt('0.4.9'), at041)
    assert.notEqual(await hashAt('0.5.0'), at041)
  })

  it('finds events() under an alias, as a namespace member, and hoisted out of the definition', async () => {
    await vali('1.0.0')
    const variants = [
      `
import { browserAllowed, defineMachine, events as declare } from '@statorjs/stator/machine'
import * as v from 'vali'
export default defineMachine({ name: 'A', lifecycle: 'session', events: declare({ ADD: v.object({ by: v.number() }) }), context: {}, initial: 'a', states: { a: {} } })
`,
      `
import * as m from '@statorjs/stator/machine'
import * as v from 'vali'
export default m.defineMachine({ name: 'A', lifecycle: 'session', events: m.events({ ADD: v.object({ by: v.number() }) }), context: {}, initial: 'a', states: { a: {} } })
`,
      // A machine with an effect names its union, so the call is hoisted.
      MACHINE('Events', { head: 'const Events = events({ ADD: v.object({ by: v.number() }) })' }),
    ]
    for (const source of variants) {
      await write('machines/schemas.ts', source)
      assert.deepStrictEqual((await one()).packages, ['vali@1'])
    }
  })

  it('keeps the full version of a validator a guard also calls', async () => {
    await write(
      'machines/schemas.ts',
      MACHINE('events({ ADD: v.object({ by: v.number() }) })', {
        guard: '(_ctx, ev) => v.is(ev)',
      }),
    )
    const at100 = await hashAt('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['vali@1.0.0'])
    assert.notEqual(await hashAt('1.0.1'), at100)
  })

  it('counts by its major a validator used for a schema declared beside the map', async () => {
    await write(
      'machines/schemas.ts',
      MACHINE('events({ ADD: Add })', { head: 'const Add = v.object({ by: v.number() })' }),
    )
    await vali('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['vali@1'])
  })

  it('keeps the full version when the schema comes from a shared module that is bundled anyway: that errs toward a reset', async () => {
    // The validator is external to the measurement, so nothing says that a
    // call to it in another module is free of side effects, and that module
    // is still reached for `isBig`.
    await write(
      'lib/schemas.ts',
      "import * as v from 'vali'\nexport const Add = v.object({ by: v.number() })\nexport const isBig = (n: number) => n > 9\n",
    )
    await write(
      'machines/schemas.ts',
      MACHINE('events({ ADD: Add })', {
        head: "import { Add, isBig } from '../lib/schemas.ts'",
        guard: '(ctx) => isBig(ctx.n)',
      }),
    )
    await vali('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['vali@1.0.0'])
  })

  it('counts by its major a validator reached through a module that holds only schemas', async () => {
    await write(
      'lib/schemas.ts',
      "import * as v from 'vali'\nexport const Add = v.object({ by: v.number() })\n",
    )
    await write(
      'machines/schemas.ts',
      MACHINE('events({ ADD: Add })', { head: "import { Add } from '../lib/schemas.ts'" }),
    )
    await vali('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['vali@1'])
  })

  it('keeps the full version of a package imported for its side effects alone', async () => {
    await write(
      'node_modules/setup/package.json',
      JSON.stringify({ name: 'setup', version: '3.2.1', type: 'module', main: 'index.js' }),
    )
    await write('node_modules/setup/index.js', 'globalThis.ready = true\n')
    await write('machines/schemas.ts', `import 'setup'\n${INLINE()}`)
    await vali('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['setup@3.2.1', 'vali@1'])
  })

  it('counts a package by its full version when the machine has no events() call', async () => {
    await write('machines/schemas.ts', MACHINE("{} as { type: 'ADD' }", { guard: '() => v.is(1)' }))
    await vali('1.0.0')
    assert.deepStrictEqual((await one()).packages, ['vali@1.0.0'])
  })
})

import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { after, afterEach, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkStack } from '../src/cli/commands/check.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '.tmp-check-read-sources')

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    noEmit: true,
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    lib: ['ES2022', 'DOM', 'DOM.Iterable'],
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    rootDirs: ['.', '.stator/types', '.stator/check'],
    jsx: 'preserve',
    types: [],
  },
  include: ['**/*.ts', '**/*.stator', '.stator/check/**/*.tsx'],
})

const MACHINE = (name: string, context: string, selectors: string) =>
  "import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'\n" +
  `export default defineMachine({\n  name: '${name}',\n  lifecycle: 'session',\n` +
  `  events: events({ GO: browserAllowed() }),\n  context: ${context},\n  initial: 'idle',\n` +
  `  states: { idle: {} },\n  selectors: ${selectors},\n})\n`

const HEAD =
  "---\nimport Stock from '../machines/stock.ts'\nimport Settings from '../machines/settings.ts'\n" +
  "import { overMin, worth } from '../lib/rules.ts'\n" +
  'const [stock, settings] = Stator.machines([Stock, Settings])\n'

async function app(frontmatter: string, markup: string): Promise<string> {
  await rm(root, { recursive: true, force: true })
  for (const dir of ['routes', 'machines', 'lib']) await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, 'tsconfig.json'), TSCONFIG)
  await writeFile(
    join(root, 'machines/stock.ts'),
    MACHINE('Stock', '{ qty: 3 }', '{ qty: (ctx) => ctx.qty }'),
  )
  await writeFile(
    join(root, 'machines/settings.ts'),
    MACHINE('Settings', '{ min: 1 }', '{ min: (ctx) => ctx.min }'),
  )
  await writeFile(
    join(root, 'lib/rules.ts'),
    "import type { InstanceOf } from '@statorjs/stator/template'\n" +
      "import type Settings from '../machines/settings.ts'\n" +
      'export const overMin = (qty: number, settings: InstanceOf<typeof Settings>): boolean =>\n' +
      '  qty > settings.min\n' +
      'export const double = (qty: number): number => qty * 2\n' +
      "import { collection } from '@statorjs/stator/collection'\n" +
      "export const prices = collection<number>({ name: 'prices' })\n" +
      "export const worth = (qty: number): number => qty * (prices.get('unit') ?? 0)\n",
  )
  await writeFile(join(root, 'routes/index.stator'), `${HEAD}${frontmatter}---\n${markup}\n`)
  const stderr = mock.method(process.stderr, 'write', () => true)
  mock.method(process.stdout, 'write', () => true)
  await checkStack(root)
  return stderr.mock.calls.map((c) => String(c.arguments[0])).join('')
}

afterEach(() => mock.restoreAll())
after(() => rm(root, { recursive: true, force: true }))

describe('stator check: a read whose selector reaches a source it was not given', () => {
  it('reports a machine named in the selector', async () => {
    const out = await app('', '<p>{read(stock, (s) => s.qty > settings.min)}</p>')
    assert.match(
      out,
      /routes\/index\.stator:7:\d+ - warning: this read's selector reaches the machine 'settings'/,
    )
  })

  it('reports a machine a frontmatter helper reaches', async () => {
    const out = await app(
      'const low = (qty: number) => qty <= settings.min\n',
      '<p>{read(stock, (s) => low(s.qty))}</p>',
    )
    assert.match(out, /reaches the machine 'settings' through low\(\)/)
  })

  it('reports a machine reached two helpers down', async () => {
    const out = await app(
      'const floor = () => settings.min\nconst low = (qty: number) => qty <= floor()\n',
      '<p>{read(stock, (s) => low(s.qty))}</p>',
    )
    assert.match(out, /through low\(\) → floor\(\)/)
  })

  it('passes a read that was given both', async () => {
    const out = await app('', '<p>{read([stock, settings], (s, t) => s.qty > t.min)}</p>')
    assert.doesNotMatch(out, /warning/)
  })

  it('passes a helper that reads nothing live, here or imported', async () => {
    const out = await app(
      'const label = (qty: number) => `${qty} left`\n',
      '<p>{read(stock, (s) => label(double(s.qty)))}</p>'.replace(
        'double',
        '((n: number) => n * 2)',
      ),
    )
    assert.doesNotMatch(out, /warning/)
  })

  it('reports a machine handed to an imported helper from inside the selector', async () => {
    const out = await app('', '<p>{read(stock, (s) => overMin(s.qty, settings))}</p>')
    assert.match(out, /reaches the machine 'settings'/)
  })

  it('reports a collection an imported helper reads', async () => {
    const out = await app('', '<p>{read(stock, (s) => worth(s.qty))}</p>')
    assert.match(out, /reaches the collection 'prices' through worth\(\)/)
  })

  it('reports a machine a selector passed by name reaches', async () => {
    const out = await app(
      'const lowStock = (s: { qty: number }) => s.qty <= settings.min\n',
      '<p>{read(stock, lowStock)}</p>',
    )
    assert.match(out, /reaches the machine 'settings' through lowStock\(\)/)
  })

  it('counts each as a warning, and does not fail the check', async () => {
    const out = await app('', '<p>{read(stock, (s) => s.qty > settings.min)}</p>')
    assert.match(out, /warning/)
    assert.doesNotMatch(out, /typecheck failed/)
  })

  it('passes the same machine named again inside its own read', async () => {
    const out = await app('', '<p>{read(stock, () => stock.qty)}</p>')
    assert.doesNotMatch(out, /warning/)
  })
})

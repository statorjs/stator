import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { distImports } from '../src/build/artifact.ts'
import { buildApp } from '../src/build/build.ts'
import { compileLibrary } from '../src/build/compile-library.ts'
import { loadProductionHead } from '../src/build/head.ts'
import { createApp } from '../src/server/create-app.ts'

/**
 * Two edges of `#` subpath imports in the build. A `#` alias whose target names
 * a package (`"#ui/*": "@acme/ui/*"`) keeps its `.stator` specifier as written,
 * so the built app asks the package for its own `./card.stator` export rather
 * than a `card.stator.ts` the package does not export. And a `#` import read
 * from a nested `package.json` (Node resolves `#` from the nearest package
 * scope) builds, with that manifest's `.stator` paths renamed for dist like
 * the root's, and works at start.
 *
 * Each app lives under the package so `@statorjs/stator` resolves through its
 * self-link; the library is compiled in place with `build:lib`, as a published
 * one would be.
 */

const here = dirname(fileURLToPath(import.meta.url))
const base = resolve(here, 'fixtures/.tmp-subpath-edges')
after(() => rmSync(base, { recursive: true, force: true }))

const write = (root: string, files: Record<string, string>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

const ROUTE_HEAD = `import { defineRoute } from '@statorjs/stator/server'
import { html } from '@statorjs/stator/template'
`
const route = (imports: string, body: string) =>
  `${imports}\n${ROUTE_HEAD}\nexport const GET = defineRoute({\n  machines: [],\n  render: () => html\`<html><head><title>edges</title></head><body>${body}</body></html>\`,\n})\n`

let n = 0
async function scaffold(app: Record<string, string>): Promise<string> {
  const root = join(base, `app-${n++}`)
  rmSync(root, { recursive: true, force: true })
  const ui = join(root, 'node_modules/@acme/ui')
  write(ui, {
    'package.json': JSON.stringify({
      name: '@acme/ui',
      version: '1.0.0',
      type: 'module',
      exports: {
        './card.stator': './src/card.stator.ts',
        './chip.stator': './src/chip.stator.ts',
      },
      peerDependencies: { '@statorjs/stator': '*' },
    }),
    'src/card.stator':
      '<div class="ui-card">ui card</div>\n\n<style>\n  .ui-card { color: teal; }\n</style>\n',
    'src/chip.stator':
      '<span class="ui-chip">ui chip</span>\n\n<style>\n  .ui-chip { color: olive; }\n</style>\n',
  })
  await compileLibrary({ root: ui, dir: join(ui, 'src') })
  write(root, app)
  return root
}

async function serve(outDir: string): Promise<string> {
  const { headExtras, buildId, machines } = await loadProductionHead(outDir)
  const served = await createApp({
    machinesDir: join(outDir, 'machines'),
    routesDir: join(outDir, 'routes'),
    staticDir: join(outDir, 'static'),
    headExtras,
    buildId,
    machineHashes: machines,
  })
  const res = await served.fetch(new Request('http://localhost/'))
  const html = await res.text()
  assert.equal(res.status, 200, html)
  return html
}

const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'))

describe('build: a # alias whose target names a package', () => {
  it("keeps the .stator specifier, so the package's own export resolves at start", async () => {
    const root = await scaffold({
      'package.json': JSON.stringify({
        name: 'edges-pkg',
        type: 'module',
        imports: {
          '#ui/*': '@acme/ui/*',
          '#chip.stator': '@acme/ui/chip.stator',
          '#local/*': './components/*',
          '#mixed.stator': { node: '@acme/ui/card.stator', default: './components/local.stator' },
        },
      }),
      'routes/index.ts': route(
        "import card from '#ui/card.stator'\nimport chip from '#chip.stator'\nimport local from '#local/local.stator'\nimport mixed from '#mixed.stator'",
        '${card()}${chip()}${local()}${mixed()}',
      ),
      'components/local.stator':
        '<p class="local">local</p>\n\n<style>\n  .local { color: maroon; }\n</style>\n',
    })
    const outDir = join(root, 'dist')
    await buildApp({ root, outDir })

    const built = readFileSync(join(outDir, 'routes/index.ts'), 'utf8')
    assert.ok(built.includes("'#ui/card.stator'"), 'a package pattern target stays as written')
    assert.ok(built.includes("'#chip.stator'"), 'a package exact target stays as written')
    assert.ok(built.includes("'#mixed.stator'"), 'the leaf taken names a package: as written')
    assert.ok(built.includes("'#local/local.stator.ts'"), 'a local target is renamed')

    assert.deepStrictEqual(readJson(join(outDir, 'package.json')).imports, {
      '#ui/*': '@acme/ui/*',
      '#chip.stator': '@acme/ui/chip.stator',
      '#local/*': './components/*',
      '#mixed.stator': { node: '@acme/ui/card.stator', default: './components/local.stator.ts' },
    })

    const manifest = readJson(join(outDir, 'stator-manifest.json'))
    const sheet = manifest.routeCss['routes/index.ts']
    assert.ok(sheet, JSON.stringify(manifest.routeCss))
    const css = readFileSync(join(outDir, sheet.replace(/^\//, '')), 'utf8')
    for (const color of ['teal', 'olive', 'maroon']) assert.ok(css.includes(color), color)

    const html = await serve(outDir)
    assert.ok(html.includes('ui card'))
    assert.ok(html.includes('ui chip'))
    assert.ok(html.includes('class="local'))
  })

  it('renames a mixed conditional key when the leaf taken is local', async () => {
    const root = await scaffold({
      'package.json': JSON.stringify({
        name: 'edges-mixed',
        type: 'module',
        imports: {
          '#mixed.stator': { import: './components/local.stator', default: '@acme/ui/card.stator' },
        },
      }),
      'routes/index.ts': route("import mixed from '#mixed.stator'", '${mixed()}'),
      'components/local.stator': '<p class="local">local</p>\n',
    })
    const outDir = join(root, 'dist')
    await buildApp({ root, outDir })
    assert.ok(readFileSync(join(outDir, 'routes/index.ts'), 'utf8').includes("'#mixed.stator.ts'"))
    assert.deepStrictEqual(readJson(join(outDir, 'package.json')).imports, {
      '#mixed.stator.ts': {
        import: './components/local.stator.ts',
        default: '@acme/ui/card.stator',
      },
    })
    assert.ok((await serve(outDir)).includes('class="local'))
  })
})

describe('distImports: package targets', () => {
  it('renames a .stator key only when the target it resolves to is in the app', () => {
    assert.deepStrictEqual(
      distImports({
        '#a.stator': './a.stator',
        '#b.stator': '@acme/ui/b.stator',
        '#c/*.stator': '@acme/ui/*.stator',
        '#d/*.stator': ['./d/*.stator'],
        '#e.stator': { require: './e.cjs', default: '@acme/ui/e.stator' },
        '#f.stator': { require: '@acme/ui/f.stator' },
      }),
      {
        '#a.stator.ts': './a.stator.ts',
        '#b.stator': '@acme/ui/b.stator',
        '#c/*.stator': '@acme/ui/*.stator',
        '#d/*.stator.ts': ['./d/*.stator.ts'],
        '#e.stator': { require: './e.cjs', default: '@acme/ui/e.stator' },
        '#f.stator.ts': { require: '@acme/ui/f.stator' },
      },
    )
  })
})

describe('build: a # import read from a nested package.json', () => {
  it('builds, renames the nested .stator paths for dist, and works at start', async () => {
    const root = await scaffold({
      'package.json': JSON.stringify({ name: 'edges-nested', type: 'module' }),
      'routes/index.ts': route("import { parts } from '../lib/index.ts'", '${parts()}'),
      'lib/package.json': JSON.stringify({
        type: 'module',
        imports: { '#parts/*': './parts/*', '#badge.stator': './parts/badge.stator' },
      }),
      'lib/index.ts':
        "import badge from '#badge.stator'\nimport pill from '#parts/pill.stator'\nimport { label } from '#parts/label.ts'\nexport const parts = () => [badge(), pill(), label]\n",
      'lib/parts/badge.stator':
        '<span class="nbadge">nested badge</span>\n\n<style>\n  .nbadge { color: navy; }\n</style>\n',
      'lib/parts/pill.stator':
        '<span class="npill">nested pill</span>\n\n<style>\n  .npill { color: sienna; }\n</style>\n',
      'lib/parts/label.ts': "export const label = 'nested label'\n",
    })
    const outDir = join(root, 'dist')
    await buildApp({ root, outDir })

    assert.deepStrictEqual(readJson(join(outDir, 'lib/package.json')), {
      type: 'module',
      imports: { '#parts/*': './parts/*', '#badge.stator.ts': './parts/badge.stator.ts' },
    })
    const manifest = readJson(join(outDir, 'stator-manifest.json'))
    const sheet = manifest.routeCss['routes/index.ts']
    assert.ok(sheet, JSON.stringify(manifest.routeCss))
    const css = readFileSync(join(outDir, sheet.replace(/^\//, '')), 'utf8')
    assert.ok(css.includes('navy') && css.includes('sienna'), css)

    const html = await serve(outDir)
    assert.ok(html.includes('nested badge'))
    assert.ok(html.includes('nested pill'))
    assert.ok(html.includes('nested label'))
  })

  it('copies a nested manifest byte for byte when it names no .stator path', async () => {
    const text = '{ "type": "module", "imports": { "#parts/*": "./parts/*" } }\n'
    const root = await scaffold({
      'package.json': JSON.stringify({ name: 'edges-verbatim', type: 'module' }),
      'routes/index.ts': route("import { label } from '../lib/index.ts'", '${label}'),
      'lib/package.json': text,
      'lib/index.ts': "export { label } from '#parts/label.ts'\n",
      'lib/parts/label.ts': "export const label = 'verbatim label'\n",
    })
    const outDir = join(root, 'dist')
    await buildApp({ root, outDir })
    assert.equal(readFileSync(join(outDir, 'lib/package.json'), 'utf8'), text)
    assert.ok((await serve(outDir)).includes('verbatim label'))
  })

  it('still refuses a # import no nested or root key matches', async () => {
    const root = await scaffold({
      'package.json': JSON.stringify({ name: 'edges-miss', type: 'module' }),
      'routes/index.ts': route("import { label } from '../lib/index.ts'", '${label}'),
      'lib/package.json': JSON.stringify({ type: 'module', imports: { '#parts/*': './parts/*' } }),
      'lib/index.ts': "import { label } from '#nope/label.ts'\nexport { label }\n",
    })
    await assert.rejects(
      buildApp({ root, outDir: join(root, 'dist') }),
      /lib\/index\.ts:1 {2}'#nope\/label\.ts': no key of the `imports` in lib\/package\.json matches it/,
    )
  })
})

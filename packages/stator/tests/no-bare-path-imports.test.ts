import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { discoverFlows } from '../src/server/flows.ts'

/**
 * A path is not a module specifier. `import('/app/flows/a.ts')` happens to
 * work where paths start with a slash, and on Windows `import('D:\\app\\a.ts')`
 * is refused as a URL with the scheme `d:`. So an `import()` of anything the
 * framework worked out at run time goes through `pathToFileURL`.
 */

const here = dirname(fileURLToPath(import.meta.url))
const src = resolve(here, '../src')

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(path)
    else if (entry.name.endsWith('.ts')) yield path
  }
}

/** The argument of each `import(…)` call in code, comments left out. */
function dynamicImports(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  return [...code.matchAll(/(?<![.\w])import\(\s*([^)]*?)\s*\)/g)].map((m) => m[1] ?? '')
}

/** A string literal, or a template that starts as a relative or package
 *  specifier, names a module. Anything else is a value worked out at run time. */
const isSpecifier = (arg: string) =>
  /^(['"])[^'"]*\1$/.test(arg) || /^`(\.{1,2}\/|[@a-z])/.test(arg)

describe('an import() of a path', () => {
  it('goes through a file URL everywhere in the framework', () => {
    const bare: string[] = []
    for (const file of sources(src)) {
      for (const arg of dynamicImports(readFileSync(file, 'utf8'))) {
        if (isSpecifier(arg) || arg.includes('pathToFileURL')) continue
        bare.push(`${relative(src, file).replace(/\\/g, '/')}: import(${arg})`)
      }
    }
    assert.deepEqual(bare, [])
  })

  it('loads the flows of a directory given as a path', async () => {
    const flows = await discoverFlows(resolve(here, 'fixtures/flows'))
    assert.ok(flows.length > 0)
  })
})

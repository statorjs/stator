import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * A library that publishes a machine emits a declaration for it, and the
 * type of a machine declared with `events()` carries a symbol key. A
 * declaration can only name a symbol its file imports, so the machine entry
 * has to export that key for a library to import. This runs the declaration
 * emit over two fixture files to prove the export is there and is enough.
 */

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name: string) => resolve(here, 'fixtures/event-schemas-declarations', name)

function declarationErrors(file: string): string[] {
  const program = ts.createProgram([file], {
    declaration: true,
    emitDeclarationOnly: true,
    strict: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
  })
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file?.fileName === file)
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`)
}

describe('event schemas: declarations for a published machine', () => {
  it('emits when the machine file imports the key from the machine entry', () => {
    assert.deepEqual(declarationErrors(fixture('named.ts')), [])
  })

  it('without the import, the one error is the key that cannot be named', () => {
    const errors = declarationErrors(fixture('unnamed.ts'))
    assert.equal(errors.length, 1)
    assert.match(errors[0] ?? '', /'CHECKED'/)
  })
})

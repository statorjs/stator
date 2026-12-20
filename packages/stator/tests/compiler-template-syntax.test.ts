import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CompileError } from '../src/compiler/diagnostics.ts'
import { compile } from '../src/compiler/index.ts'

function errorOf(src: string): CompileError {
  try {
    compile(src, { id: 'c.stator' })
  } catch (err) {
    assert.ok(err instanceof CompileError, String(err))
    return err
  }
  throw new Error('compiled without an error')
}

describe('compiler: a template that does not parse', () => {
  it('rejects an HTML comment and says what to write', () => {
    const err = errorOf('<main>\n  <p>one</p>\n  <!-- a note -->\n</main>')
    assert.match(err.message, /template syntax error/)
    assert.match(err.message, /HTML comment/)
    assert.match(err.message, /\{\/\* … \*\/\}/)
    assert.equal(err.loc?.line, 3)
  })

  it('rejects a closing tag with nothing open', () => {
    const err = errorOf('<main>\n  line</br>\n</main>')
    assert.match(err.message, /template syntax error/)
    assert.equal(err.loc?.line, 2)
  })

  it('rejects an expression that is not closed', () => {
    const err = errorOf('<main>\n  <p>{count</p>\n</main>')
    assert.match(err.message, /template syntax error/)
    assert.equal(err.loc?.line, 2)
  })

  it('locates the error past the frontmatter', () => {
    const err = errorOf('---\nconst a = 1\n---\n<main>\n  <!-- note -->\n</main>')
    assert.equal(err.loc?.line, 5)
  })

  it('accepts a JSX comment, a doctype and an inline script', () => {
    assert.doesNotThrow(() =>
      compile(
        '<!doctype html>\n<html><body>{/* a note */}<script is:inline>if (a < b) { go() }</script></body></html>',
        { id: 'c.stator' },
      ),
    )
  })
})

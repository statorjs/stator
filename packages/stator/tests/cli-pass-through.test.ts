import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { testArgs } from '../src/cli/commands/test.ts'
import { passThroughArgs } from '../src/cli/pass-through.ts'

const OWN = {
  root: { type: 'string' },
  port: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const

describe('passThroughArgs', () => {
  it('keeps flags and positionals after the command, in order', () => {
    assert.deepEqual(
      passThroughArgs(['test', '--test-only', 'a.test.ts', '--test-name-pattern=saves'], OWN),
      ['--test-only', 'a.test.ts', '--test-name-pattern=saves'],
    )
  })

  it("leaves out Stator's own options, wherever they are and however they are written", () => {
    assert.deepEqual(
      passThroughArgs(
        ['--root', 'apps/x', 'test', '--port=4000', '--watch', '-h', 'b.test.ts'],
        OWN,
      ),
      ['--watch', 'b.test.ts'],
    )
  })

  it('passes a flag and its separate value through as typed', () => {
    assert.deepEqual(passThroughArgs(['test', '--test-name-pattern', 'saves'], OWN), [
      '--test-name-pattern',
      'saves',
    ])
  })

  it('keeps a short flag and the option terminator', () => {
    assert.deepEqual(passThroughArgs(['test', '-u', '--', '--odd-name.test.ts'], OWN), [
      '-u',
      '--',
      '--odd-name.test.ts',
    ])
  })

  it('is empty when nothing follows the command', () => {
    assert.deepEqual(passThroughArgs(['test'], OWN), [])
    assert.deepEqual(passThroughArgs(['--root', 'x', 'test'], OWN), [])
  })
})

describe('stator test with flags', () => {
  it("hands the runner the caller's flags and still supplies the default patterns", () => {
    const args = testArgs(passThroughArgs(['test', '--test-name-pattern=saves'], OWN))
    assert.ok(args.includes('--test-name-pattern=saves'))
    assert.ok(args.includes('**/*.test.ts'))
  })
})

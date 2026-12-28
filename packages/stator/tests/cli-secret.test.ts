import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const bin = join(import.meta.dirname, '..', 'src', 'cli', 'stator.js')
const secret = () => spawnSync(process.execPath, [bin, 'secret'], { encoding: 'utf8' })

describe('stator secret', () => {
  it('prints one long random string and nothing else', () => {
    const run = secret()
    assert.equal(run.status, 0)
    assert.equal(run.stderr, '')
    assert.match(run.stdout, /^[A-Za-z0-9_-]{43}\n$/)
  })

  it('prints a different one each time', () => {
    assert.notEqual(secret().stdout, secret().stdout)
  })
})

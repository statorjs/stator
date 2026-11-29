import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { describeMachine } from '../src/engine/index.ts'
import { createApp } from '../src/server/create-app.ts'
import Copy from './fixtures/plain-spread/machines/copy.ts'
import { GET as page } from './fixtures/plain-spread/routes/page.ts'

/**
 * A definition copied into a plain object (`{ ...page, live: true }`,
 * `{ ...Machine, name: 'M2' }`) without going back through its definer. The
 * copy carries `machines` / `peers` and no `reads`: the deprecated alias is
 * not enumerable. The framework reads the new names, so such a copy works.
 */

const fixture = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/plain-spread')

describe('a definition copied into a plain object', () => {
  it('has the new name and no reads', () => {
    assert.ok(!Object.keys(Copy).includes('reads'))
    assert.equal(Copy.peers.length, 1)
    assert.ok(!Object.keys(page).includes('reads'))
    assert.equal(page.machines.length, 1)
  })

  it('is described by its peers', () => {
    const described = describeMachine(Copy as never)
    assert.deepStrictEqual(described.peers, ['BaseMachine'])
    assert.deepStrictEqual(described.reads, ['BaseMachine'])
  })

  it('serves a page, a data route and a command route, with its peer loaded', async () => {
    const app = await createApp({
      machinesDir: resolve(fixture, 'machines'),
      routesDir: resolve(fixture, 'routes'),
    })
    const html = await app.fetch(new Request('http://localhost/page'))
    assert.equal(html.status, 200)
    assert.match(await html.text(), /seen 7/)

    const data = await app.fetch(new Request('http://localhost/data.json'))
    assert.equal(data.status, 200)
    assert.deepStrictEqual(await data.json(), { seen: 7 })

    const command = await app.fetch(
      new Request('http://localhost/command', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      }),
    )
    assert.equal(command.status, 200)
    assert.equal(await command.text(), 'ran')
  })
})

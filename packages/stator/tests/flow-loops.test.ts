import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { flowLoopErrors } from '../src/build/flow-loops.ts'

/**
 * `stator check` reads an app's flows and machines for a chain of flows that
 * comes back to where it began with nothing on the way to stop it.
 */

async function app(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stator-flow-loops-'))
  for (const [path, code] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), code)
  }
  return root
}

const machine = (name: string, on: string) => `
import { defineMachine, events } from '@statorjs/stator/machine'
export default defineMachine({
  name: '${name}',
  lifecycle: 'shared',
  events: events({}),
  emits: ['PING', 'PONG', 'DONE'],
  context: { n: 0 },
  initial: 'open',
  states: { open: { on: ${on} } },
  selectors: {},
})
`

const imports = `
import { defineFlow, to } from '@statorjs/stator/server'
import A from '../machines/a.ts'
import B from '../machines/b.ts'
`

describe('flows that set one another off without end', () => {
  it('finds two flows that answer each other, and says how', async () => {
    const root = await app({
      'machines/a.ts': machine('A', `{ HIT: { do: (ctx) => { ctx.n += 1 }, emit: 'PING' } }`),
      'machines/b.ts': machine('B', `{ HIT: { emit: 'PONG' } }`),
      'flows/game.ts': `${imports}
export const serve = defineFlow({ from: A, event: 'PING', send: () => to(B, { type: 'HIT' }) })
export const back = defineFlow({ from: B, event: 'PONG', send: () => to(A, { type: 'HIT' }) })
`,
    })
    try {
      const errors = await flowLoopErrors(root)
      assert.equal(errors.length, 1, 'one loop, said once')
      assert.match(
        errors[0] ?? '',
        /^flows\/game\.ts:\d+: these flows set one another off without end/,
      )
      assert.match(
        errors[0] ?? '',
        /game\.serve\n\s+sends HIT to b, which announces PONG\n\s+game\.back/,
      )
      assert.match(errors[0] ?? '', /Give one of the flows a `when`/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('finds a flow that sets itself off, through an instance named by key', async () => {
    const root = await app({
      'machines/a.ts': machine('A', `{ HIT: [{ when: (ctx) => ctx.n > 3 }, { emit: 'PING' }] }`),
      'machines/b.ts': machine('B', `{}`),
      'flows/again.ts': `${imports}
export const again = defineFlow({
  from: A,
  event: ['PING', 'DONE'],
  send: (_fact, { who }) => [to(A.at(who.key), { type: 'HIT' })],
})
`,
    })
    try {
      assert.equal((await flowLoopErrors(root)).length, 1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('leaves alone a chain that a when decides, on a flow or on a transition', async () => {
    const root = await app({
      'machines/a.ts': machine(
        'A',
        `{ HIT: { emit: 'PING' }, TRY: { when: (ctx) => ctx.n < 3, emit: 'DONE' } }`,
      ),
      'machines/b.ts': machine('B', `{ HIT: { emit: 'PONG' } }`),
      'flows/game.ts': `${imports}
export const serve = defineFlow({
  from: A,
  event: 'PING',
  when: (_fact, { peers }) => peers !== undefined,
  send: () => to(B, { type: 'HIT' }),
})
export const back = defineFlow({ from: B, event: 'PONG', send: () => to(A, { type: 'HIT' }) })
export const retry = defineFlow({ from: A, event: 'DONE', send: () => to(A, { type: 'TRY' }) })
`,
    })
    try {
      assert.deepEqual(await flowLoopErrors(root), [])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('finds nothing in a chain that ends, or in an app with no flows', async () => {
    const root = await app({
      'machines/a.ts': machine('A', `{ HIT: { emit: 'PING' } }`),
      'machines/b.ts': machine('B', `{ HIT: { emit: 'DONE' } }`),
      'flows/line.ts': `${imports}
export const on = defineFlow({ from: A, event: 'PING', send: () => to(B, { type: 'HIT' }) })
`,
    })
    const empty = await app({ 'machines/a.ts': machine('A', `{}`) })
    try {
      assert.deepEqual(await flowLoopErrors(root), [])
      assert.deepEqual(await flowLoopErrors(empty), [])
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(empty, { recursive: true, force: true })
    }
  })
})

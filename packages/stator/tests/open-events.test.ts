import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { flowOpenEventErrors, timerOpenEventErrors } from '../src/build/open-events.ts'

/**
 * `stator check` reads an app's flows and machines for an event a flow sends
 * to a shared machine that a browser may send as well.
 */

async function app(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'stator-flow-open-'))
  for (const [path, code] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), code)
  }
  return root
}

const gate = `
import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
export default defineMachine({
  name: 'Gate',
  lifecycle: 'session',
  events: events({ ASK: browserAllowed(), TOLD: browserAllowed() }),
  emits: ['asked'],
  context: {},
  initial: 'open',
  states: { open: { on: { ASK: { emit: 'asked' } } } },
})
`

const board = (opts: { events: string; access?: boolean; lifecycle?: string }) => `
import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
${opts.events.startsWith('const') ? opts.events : ''}
export default defineMachine({
  name: 'Board',
  lifecycle: '${opts.lifecycle ?? 'shared'}',
  ${opts.access === false ? '' : 'access: () => true,'}
  events: ${opts.events.startsWith('const') ? 'BoardEvents' : opts.events},
  context: {},
  initial: 'open',
  states: { open: {} },
})
`

const flow = (target = 'Board') => `
import { defineFlow, to } from '@statorjs/stator/server'
import Board from '../machines/board.ts'
import Gate from '../machines/gate.ts'

export const post = defineFlow({
  from: Gate,
  event: 'asked',
  send: () => to(${target}, { type: 'POST' }),
})
`

const errorsFor = async (boardCode: string, flowCode = flow()) =>
  flowOpenEventErrors(
    await app({
      'machines/gate.ts': gate,
      'machines/board.ts': boardCode,
      'flows/board.ts': flowCode,
    }),
  )

describe('an event a flow sends that a browser may send too', () => {
  it('is an error on a shared machine with an access rule', async () => {
    const errors = await errorsFor(board({ events: 'events({ POST: browserAllowed() })' }))
    assert.equal(errors.length, 1)
    assert.match(errors[0]!, /^flows\/board\.ts:9: flow "board\.post" sends POST to "Board"/)
    assert.match(errors[0]!, /machines\/board\.ts is a shared machine with an access rule/)
    assert.match(errors[0]!, /Declare POST with serverOnly<T>\(\)/)
  })

  it('is found through an events map that is named', async () => {
    const errors = await errorsFor(
      board({ events: 'const BoardEvents = events({ POST: null, OTHER: serverOnly() })' }),
    )
    assert.equal(errors.length, 1)
  })

  it('is found when the flow names one instance', async () => {
    const errors = await errorsFor(
      board({ events: 'events({ POST: browserAllowed() })' }),
      flow("Board.at('acme')"),
    )
    assert.equal(errors.length, 1)
  })

  it('is no error once the event is marked serverOnly, in either form', async () => {
    for (const marked of ['serverOnly()', 'serverOnly<{ id: string }>()', 'serverOnly(schema)']) {
      assert.deepEqual(await errorsFor(board({ events: `events({ POST: ${marked} })` })), [])
    }
  })

  it('is no error on a machine no browser reaches, or on a session machine', async () => {
    assert.deepEqual(
      await errorsFor(board({ events: 'events({ POST: browserAllowed() })', access: false })),
      [],
    )
    assert.deepEqual(
      await errorsFor(
        board({ events: 'events({ POST: browserAllowed() })', lifecycle: 'session' }),
      ),
      [],
    )
  })

  it('says nothing about what it cannot read, or an app with no flows', async () => {
    assert.deepEqual(await errorsFor(board({ events: 'someMap' })), [])
    assert.deepEqual(await flowOpenEventErrors(await app({ 'machines/gate.ts': gate })), [])
  })
})

describe('an event a timer sends that a browser may send too', () => {
  const timed = (opts: { events: string; access?: boolean; lifecycle?: string }) => `
import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
export default defineMachine({
  name: 'Hall',
  lifecycle: '${opts.lifecycle ?? 'shared'}',
  ${opts.access === false ? '' : 'access: () => true,'}
  events: events(${opts.events}),
  context: {},
  initial: 'open',
  states: {
    open: {
      after: [{ delay: 30, send: { type: 'SWEEP' } }],
      on: { SWEEP: () => {} },
    },
  },
})
`
  const errorsFor = async (code: string) =>
    timerOpenEventErrors(await app({ 'machines/hall.ts': code }))

  it('is an error on a shared machine with an access rule', async () => {
    const errors = await errorsFor(timed({ events: '{ SWEEP: null }' }))
    assert.equal(errors.length, 1)
    assert.match(errors[0]!, /^machines\/hall\.ts:12: a timer of "Hall" sends SWEEP/)
    assert.match(errors[0]!, /as though the time had passed/)
    assert.match(errors[0]!, /Declare SWEEP with serverOnly<T>\(\)/)
  })

  it('is no error once marked, on a machine no browser reaches, or on a session machine', async () => {
    assert.deepEqual(await errorsFor(timed({ events: '{ SWEEP: serverOnly() }' })), [])
    assert.deepEqual(await errorsFor(timed({ events: '{ SWEEP: null }', access: false })), [])
    assert.deepEqual(
      await errorsFor(timed({ events: '{ SWEEP: null }', lifecycle: 'session' })),
      [],
    )
  })

  it('says nothing for an app with no machines directory', async () => {
    assert.deepEqual(await timerOpenEventErrors(await app({ 'routes/index.ts': '' })), [])
  })
})

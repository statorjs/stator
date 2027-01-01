// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import { payload } from './helpers/payload.ts'

/**
 * A row's reads are run again when the row's item changed. An action runs on
 * a clone of the context, so after any action every item is a new object,
 * changed or not: the item is compared by content, or an event that never
 * touched a row would run that row's reads again.
 */

type Row = { id: string; [field: string]: unknown }

/** Render one keyed list, set its rows to `next`, and count how many times a
 *  row's read ran for the change. */
async function readsRunFor(initial: Row[], next: Row[]): Promise<number> {
  const Machine = defineMachine({
    name: 'AnyRows',
    lifecycle: 'session',
    events: events({ SET: browserAllowed(payload<{ rows: Row[] }>()), TOUCH: browserAllowed() }),
    context: { rows: initial, touched: 0 },
    initial: 'idle',
    states: {
      idle: {
        on: {
          SET: (ctx, ev) => {
            ctx.rows = ev.rows
          },
          TOUCH: (ctx) => {
            ctx.touched++
          },
        },
      },
    },
    selectors: { rows: (ctx) => ctx.rows },
  })
  const store = new MachineStore([Machine], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Machine])
  const m = runtime.proxyFor('AnyRows') as InstanceOf<typeof Machine>
  const state = createRenderState('s1', 'GET /')
  let runs = 0
  runInRender(
    state,
    () =>
      html`<ul>${each(
        read(m, (i) => i.rows),
        (row) =>
          html`<li>${read(row, () => {
            runs++
            return 'row'
          })}</li>`,
        { key: (r) => r.id },
      )}</ul>`,
  )
  runs = 0
  if (next === initial) runtime.processEvent('AnyRows', { type: 'TOUCH' })
  else runtime.processEvent('AnyRows', { type: 'SET', rows: next })
  assert.deepStrictEqual(recompute(state, 'AnyRows', runtime), [])
  return runs
}

describe('each: a row is compared by content', () => {
  it('an action that leaves the rows alone runs no row read', async () => {
    const rows = [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
    ]
    assert.equal(await readsRunFor(rows, rows), 0)
  })

  it('a change to one row runs that row alone', async () => {
    const runs = await readsRunFor(
      [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
      ],
      [
        { id: 'a', n: 1 },
        { id: 'b', n: 3 },
      ],
    )
    assert.equal(runs, 1)
  })

  it('equal maps, sets and dates are unchanged', async () => {
    const make = () => [{ id: 'a', m: new Map([['k', 1]]), s: new Set(['x']), d: new Date(5) }]
    assert.equal(await readsRunFor(make(), make()), 0)
  })

  it('a map with a different value is a change', async () => {
    const runs = await readsRunFor(
      [{ id: 'a', m: new Map([['k', 1]]) }],
      [{ id: 'a', m: new Map([['k', 2]]) }],
    )
    assert.equal(runs, 1)
  })

  it('a set with a different member is a change', async () => {
    const runs = await readsRunFor(
      [{ id: 'a', s: new Set(['x']) }],
      [{ id: 'a', s: new Set(['y']) }],
    )
    assert.equal(runs, 1)
  })

  it('a key added to a row is a change', async () => {
    const runs = await readsRunFor([{ id: 'a' }], [{ id: 'a', extra: undefined }])
    assert.equal(runs, 1)
  })
})

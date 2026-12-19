// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defineMachine } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'

/**
 * An unkeyed `each` whose rows have no item bindings can only be refreshed by
 * re-rendering its whole body. An action runs on a clone of the context, so
 * after ANY action every row object is a new reference — the list must be
 * compared by content, or an event that never touched the rows resends them.
 */

type Row = { id: string; label: string }

function makeMachine() {
  type Events = { type: 'BUMP' } | { type: 'RENAME'; id: string; label: string }
  return defineMachine({
    name: 'StaticRows',
    lifecycle: 'session',
    events: {} as Events,
    context: {
      count: 0,
      rows: [
        { id: 'a', label: 'label-a' },
        { id: 'b', label: 'label-b' },
      ] as Row[],
    },
    initial: 'idle',
    states: {
      idle: {
        on: {
          BUMP: (ctx) => {
            ctx.count += 1
          },
          RENAME: (ctx, ev) => {
            const row = ctx.rows.find((r) => r.id === ev.id)
            if (row) row.label = ev.label
          },
        },
      },
    },
    selectors: { rows: (ctx) => ctx.rows, count: (ctx) => ctx.count },
  })
}

async function setup() {
  const Machine = makeMachine()
  const store = new MachineStore([Machine], new InMemoryStore())
  await store.bootAppMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Machine])
  const m = runtime.proxyFor('StaticRows') as InstanceOf<ReturnType<typeof makeMachine>>
  const state = createRenderState('s1', 'GET /')
  runInRender(
    state,
    () =>
      html`<ul>${each(
        read(m, (i) => i.rows),
        (r) => html`<li>${r.label}</li>`,
      )}</ul>`,
  )
  return { runtime, state }
}

describe('each: unkeyed list with static rows', () => {
  it('an action that leaves the rows alone sends no patch', async () => {
    const { runtime, state } = await setup()
    runtime.processEvent('StaticRows', { type: 'BUMP' })
    assert.deepStrictEqual(recompute(state, 'StaticRows', runtime), [])
  })

  it('a change to a row still re-renders the list', async () => {
    const { runtime, state } = await setup()
    runtime.processEvent('StaticRows', { type: 'RENAME', id: 'b', label: 'CHANGED' })
    const patches = recompute(state, 'StaticRows', runtime)
    assert.equal(patches.length, 1)
    assert.equal(patches[0]!.op, 'html')
    assert.match(String((patches[0] as { value: string }).value), /CHANGED/)
  })

  it('a second unrelated action after a row change sends no patch', async () => {
    const { runtime, state } = await setup()
    runtime.processEvent('StaticRows', { type: 'RENAME', id: 'b', label: 'CHANGED' })
    recompute(state, 'StaticRows', runtime)
    runtime.processEvent('StaticRows', { type: 'BUMP' })
    assert.deepStrictEqual(recompute(state, 'StaticRows', runtime), [])
  })
})

describe('each: unkeyed list content comparison', () => {
  async function withRows(initial: unknown[], next: unknown[]) {
    const Machine = defineMachine({
      name: 'AnyRows',
      lifecycle: 'session',
      events: {} as { type: 'SET'; rows: unknown[] },
      context: { rows: initial },
      initial: 'idle',
      states: {
        idle: {
          on: {
            SET: (ctx, ev) => {
              ctx.rows = ev.rows
            },
          },
        },
      },
      selectors: { rows: (ctx) => ctx.rows },
    })
    const store = new MachineStore([Machine], new InMemoryStore())
    await store.bootAppMachines()
    const runtime = new SessionRuntime('s1', store)
    await runtime.loadGraph([Machine])
    const m = runtime.proxyFor('AnyRows') as InstanceOf<typeof Machine>
    const state = createRenderState('s1', 'GET /')
    runInRender(
      state,
      () =>
        html`<ul>${each(
          read(m, (i) => i.rows),
          () => html`<li>row</li>`,
        )}</ul>`,
    )
    runtime.processEvent('AnyRows', { type: 'SET', rows: next })
    return recompute(state, 'AnyRows', runtime)
  }

  it('equal maps, sets and dates are unchanged', async () => {
    const make = () => [{ m: new Map([['k', 1]]), s: new Set(['x']), d: new Date(5) }]
    assert.deepStrictEqual(await withRows(make(), make()), [])
  })

  it('a map with a different value is a change', async () => {
    const patches = await withRows([{ m: new Map([['k', 1]]) }], [{ m: new Map([['k', 2]]) }])
    assert.equal(patches.length, 1)
  })

  it('a set with a different member is a change', async () => {
    const patches = await withRows([{ s: new Set(['x']) }], [{ s: new Set(['y']) }])
    assert.equal(patches.length, 1)
  })

  it('a key added to a row is a change', async () => {
    const patches = await withRows([{ id: 'a' }], [{ id: 'a', extra: undefined }])
    assert.equal(patches.length, 1)
  })
})

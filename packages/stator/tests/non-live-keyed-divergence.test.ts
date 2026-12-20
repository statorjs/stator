// @env happy-dom
// A page that is not live hears nothing between its own events. When the
// server's state has moved on without it (a second tab on the same session, or
// another visitor changing shared state), the next event it sends is answered
// with keyed-list ops computed from the server's rows, and those ops address
// rows by index.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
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
import { applyPatches } from '../src/wire/apply.ts'

type Events = { type: 'ADD_FIRST'; id: string } | { type: 'REMOVE'; id: string }

function makeList() {
  return defineMachine({
    name: 'Rows',
    lifecycle: 'session',
    events: {} as Events,
    context: { ids: ['a', 'b'] },
    initial: 'idle',
    states: {
      idle: {
        on: {
          ADD_FIRST: (ctx, ev) => {
            ctx.ids.unshift(ev.id)
          },
          REMOVE: (ctx, ev) => {
            ctx.ids = ctx.ids.filter((id) => id !== ev.id)
          },
        },
      },
    },
    selectors: { ids: (ctx) => ctx.ids },
  })
}

let runtime: SessionRuntime | undefined

afterEach(() => {
  runtime?.dispose()
  runtime = undefined
})

describe('a non-live page whose DOM is behind the server', () => {
  // The server renders a fresh baseline from current state for every POST, as
  // the event endpoint does, so the page's own DOM is never consulted.
  it('removes the row the event named', { todo: 'needs a wire decision' }, async () => {
    const Rows = makeList()
    const store = new MachineStore([Rows], new InMemoryStore())
    await store.bootAppMachines()
    runtime = new SessionRuntime('s1', store)
    await runtime.loadGraph([Rows])
    const rows = runtime.proxyFor('Rows') as InstanceOf<ReturnType<typeof makeList>>
    const render = (state: ReturnType<typeof createRenderState>) =>
      runInRender(
        state,
        () =>
          html`<ul>${each(
            read(rows, (m) => m.ids),
            (id: string) => html`<li data-key="${id}">${id}</li>`,
            { key: (id: string) => id },
          )}</ul>`,
      )

    // Tab A loads the page and shows rows a and b.
    document.body.innerHTML = render(createRenderState('s1', 'GET /rows')).html
    const shown = () =>
      Array.from(document.querySelector('ul')!.children).map((li) => li.getAttribute('data-key'))
    assert.deepStrictEqual(shown(), ['a', 'b'])

    // Tab B, same session, adds a row at the top. Tab A is not live and is not told.
    runtime.processEvent('Rows', { type: 'ADD_FIRST', id: 'c' })

    // Tab A removes row a. The server diffs from a fresh render of [c, a, b].
    const baseline = createRenderState('s1', 'GET /rows')
    render(baseline)
    runtime.processEvent('Rows', { type: 'REMOVE', id: 'a' })
    applyPatches(recompute(baseline, 'Rows', runtime))

    // Row a is the one that must be gone from tab A.
    assert.ok(!shown().includes('a'), `tab A still shows a: [${shown().join(', ')}]`)
  })
})

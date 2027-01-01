// @env happy-dom
// A page that is not live hears nothing between its own events. When the
// server's state has moved on without it (a second tab on the same session, or
// another visitor changing shared state), the next event it sends is answered
// with keyed-list ops computed from the server's rows, and those ops address
// rows by index. Each op names a row by key, and a page that shows a different
// row at that index reloads instead of applying the batch.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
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
import { applyPatches } from '../src/wire/apply.ts'
import { payload } from './helpers/payload.ts'

type Events =
  | { type: 'ADD_FIRST'; id: string }
  | { type: 'REMOVE'; id: string }
  | { type: 'TO_FRONT'; id: string }

function makeList() {
  return defineMachine({
    name: 'Rows',
    lifecycle: 'session',
    events: events({
      ADD_FIRST: browserAllowed(payload<{ id: string }>()),
      REMOVE: browserAllowed(payload<{ id: string }>()),
      TO_FRONT: browserAllowed(payload<{ id: string }>()),
    }),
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
          TO_FRONT: (ctx, ev) => {
            ctx.ids = [ev.id, ...ctx.ids.filter((id) => id !== ev.id)]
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

const shown = () =>
  Array.from(document.querySelector('ul')!.children).map((li) => li.getAttribute('data-key'))

/** Tab A's page showing rows a and b, and a way to send it an event the way
 *  the event endpoint answers one: diffed from a fresh render of the server's
 *  current rows, so the page's own DOM is never consulted. */
async function openTabA() {
  const Rows = makeList()
  const store = new MachineStore([Rows], new InMemoryStore())
  await store.bootSharedMachines()
  runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Rows])
  const session = runtime
  const rows = session.proxyFor('Rows') as InstanceOf<ReturnType<typeof makeList>>
  const render = (state: ReturnType<typeof createRenderState>) =>
    runInRender(
      state,
      () =>
        html`<ul>${each(
          read(rows, (m) => m.ids),
          (id) => html`<li data-key="${id.key}">${id.key}</li>`,
          { key: (id: string) => id },
        )}</ul>`,
    )
  document.body.innerHTML = render(createRenderState('s1', 'GET /rows')).html
  assert.deepStrictEqual(shown(), ['a', 'b'])

  let reloads = 0
  const send = (event: Events) => {
    const baseline = createRenderState('s1', 'GET /rows')
    render(baseline)
    session.processEvent('Rows', event)
    applyPatches(recompute(baseline, 'Rows', session), () => {
      reloads++
      document.body.innerHTML = render(createRenderState('s1', 'GET /rows')).html
    })
  }
  /** A second tab on the same session. Tab A is not live and is not told. */
  const elsewhere = (event: Events) => session.processEvent('Rows', event)
  return { send, elsewhere, reloads: () => reloads }
}

describe('a non-live page whose DOM is behind the server', () => {
  it('reloads instead of removing the row at the index', async () => {
    const tab = await openTabA()
    tab.elsewhere({ type: 'ADD_FIRST', id: 'c' })

    // The server removes index 1 of [c, a, b]. Tab A shows b there.
    let before: string[] = []
    window.addEventListener('stator:patch-diverged', () => (before = shown() as string[]), {
      once: true,
    })
    tab.send({ type: 'REMOVE', id: 'a' })

    assert.deepStrictEqual(before, ['a', 'b'], 'no op was applied to the stale rows')
    assert.equal(tab.reloads(), 1)
    assert.deepStrictEqual(shown(), ['c', 'b'])
  })

  it('reloads instead of moving the row at the index', async () => {
    const tab = await openTabA()
    tab.elsewhere({ type: 'ADD_FIRST', id: 'c' })

    // The server moves index 2 of [c, a, b]. Tab A has no row there.
    tab.send({ type: 'TO_FRONT', id: 'b' })

    assert.equal(tab.reloads(), 1)
    assert.deepStrictEqual(shown(), ['b', 'c', 'a'])
  })

  it('reloads instead of inserting in front of a different row', async () => {
    const tab = await openTabA()
    tab.elsewhere({ type: 'ADD_FIRST', id: 'c' })

    // The server inserts in front of c. Tab A shows a at that index.
    tab.send({ type: 'ADD_FIRST', id: 'd' })

    assert.equal(tab.reloads(), 1)
    assert.deepStrictEqual(shown(), ['d', 'c', 'a', 'b'])
  })

  it('applies the ops when the page shows the rows the server diffed from', async () => {
    const tab = await openTabA()

    tab.send({ type: 'ADD_FIRST', id: 'c' })
    tab.send({ type: 'TO_FRONT', id: 'b' })
    tab.send({ type: 'REMOVE', id: 'a' })
    tab.send({ type: 'ADD_FIRST', id: 'd' })

    assert.equal(tab.reloads(), 0)
    assert.deepStrictEqual(shown(), ['d', 'b', 'c'])
  })
})

// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Entry } from '../src/collection/collection.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { match, when } from '../src/template/conditional.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { HtmlFragment, InstanceOf } from '../src/template/types.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

type Line = { sku: string; qty: number }
type Order = { id: string; label: string; open: boolean; status: 'new' | 'paid'; lines: Line[] }

let selectorRuns = 0

const Orders = defineMachine({
  name: 'OrdersMachine',
  lifecycle: 'session',
  events: events({
    SET: browserAllowed(payload<{ orders: Order[] }>()),
    UNITS: browserAllowed(payload<{ units: string }>()),
  }),
  context: { orders: [] as Order[], units: 'ea' },
  initial: 'idle',
  states: {
    idle: {
      on: {
        SET: (ctx, ev) => {
          ctx.orders = ev.orders
        },
        UNITS: (ctx, ev) => {
          ctx.units = ev.units
        },
      },
    },
  },
  selectors: {
    orders: (ctx) => {
      selectorRuns++
      return ctx.orders
    },
    units: (ctx) => ctx.units,
  },
})

const Other = defineMachine({
  name: 'OtherMachine',
  lifecycle: 'session',
  events: events({ FLIP: browserAllowed() }),
  context: { on: false },
  initial: 'idle',
  states: {
    idle: {
      on: {
        FLIP: (ctx) => {
          ctx.on = !ctx.on
        },
      },
    },
  },
  selectors: { on: (ctx) => ctx.on },
})

type OrdersProxy = InstanceOf<typeof Orders>
type OtherProxy = InstanceOf<typeof Other>

const order = (id: string, over: Partial<Order> = {}): Order => ({
  id,
  label: `label-${id}`,
  open: false,
  status: 'new',
  lines: [],
  ...over,
})

async function setup(initial: Order[]) {
  const store = new MachineStore([Orders, Other], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Orders, Other])
  runtime.processEvent('OrdersMachine', { type: 'SET', orders: initial })
  const orders = runtime.proxyFor('OrdersMachine') as OrdersProxy
  const other = runtime.proxyFor('OtherMachine') as OtherProxy
  const state = createRenderState('s1', 'GET /')
  const render = (fn: (o: OrdersProxy, x: OtherProxy) => HtmlFragment): string =>
    runInRender(state, () => fn(orders, other)).html
  const set = (next: Order[]): Patch[] => {
    runtime.processEvent('OrdersMachine', { type: 'SET', orders: next })
    return recompute(state, 'OrdersMachine', runtime)
  }
  return { runtime, state, render, set }
}

const byId = { key: (o: Order) => o.id }
const texts = (patches: Patch[]): unknown[] =>
  patches.filter((p) => p.op === 'text').map((p) => (p as { value: unknown }).value)

/** A component, as the compiler emits one: a function of its props. */
const OrderRow = (props: { row: Entry<Order> }): HtmlFragment =>
  html`<li><b>${read(props.row, (o) => o.label)}</b></li>`

describe('the row of a keyed live list is an entry', () => {
  it('is read live in a component it is passed to', async () => {
    const { render, set } = await setup([order('a'), order('b')])
    const out = render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) => OrderRow({ row }),
          byId,
        )}</ul>`,
    )
    assert.match(out, /label-a/)
    const patches = set([order('a'), order('b', { label: 'B2' })])
    assert.deepEqual(
      patches.map((p) => p.op),
      ['text'],
    )
    assert.deepEqual(texts(patches), ['B2'])
  })

  it('is read inside a when() arm, and drives the arm', async () => {
    const { render, set } = await setup([order('a')])
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) =>
            html`<li>${when(
              read(row, (o) => o.open),
              () => html`<p>${read(row, (o) => o.label)}</p>`,
            )}</li>`,
          byId,
        )}</ul>`,
    )
    const opened = set([order('a', { open: true })])
    assert.deepEqual(
      opened.map((p) => p.op),
      ['html'],
    )
    assert.match((opened[0] as { value: string }).value, /label-a/)
    const renamed = set([order('a', { open: true, label: 'A2' })])
    assert.deepEqual(texts(renamed), ['A2'])
    const closed = set([order('a', { label: 'A2' })])
    assert.deepEqual(
      closed.map((p) => [p.op, (p as { value: string }).value]),
      [['html', '']],
    )
  })

  it('drives a match()', async () => {
    const { render, set } = await setup([order('a')])
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) =>
            html`<li>${match(
              read(row, (o) => o.status),
              {
                new: () => html`<i>new</i>`,
                paid: () => html`<b>paid</b>`,
              },
            )}</li>`,
          byId,
        )}</ul>`,
    )
    const patches = set([order('a', { status: 'paid' })])
    assert.equal(patches.length, 1)
    assert.match((patches[0] as { value: string }).value, /<b>paid<\/b>/)
  })

  it('is read in an arm another machine drives', async () => {
    const { render, set, runtime, state } = await setup([order('a')])
    render(
      (m, x) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) =>
            html`<li>${when(
              read(x, (s) => s.on),
              () => html`<p>${read(row, (o) => o.label)}</p>`,
            )}</li>`,
          byId,
        )}</ul>`,
    )
    set([order('a', { label: 'A2' })])
    runtime.processEvent('OtherMachine', { type: 'FLIP' })
    const flipped = recompute(state, 'OtherMachine', runtime)
    assert.match((flipped[0] as { value: string }).value, /A2/)
    assert.deepEqual(texts(set([order('a', { label: 'A3' })])), ['A3'])
  })

  it('leaves with its row, and a read of it does not run on a row that is gone', async () => {
    const { render, set } = await setup([order('a'), order('b')])
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) => html`<li>${read(row, (o) => o.label.toUpperCase())}</li>`,
          byId,
        )}</ul>`,
    )
    const patches = set([order('b')])
    assert.deepEqual(
      patches.map((p) => p.op),
      ['remove'],
    )
    assert.deepEqual(set([order('b', { label: 'x' })]).length, 1)
  })

  it('gives a nested keyed list whose rows are handles too', async () => {
    const lines = (qty: number): Line[] => [
      { sku: 'p', qty: 1 },
      { sku: 'q', qty },
    ]
    const { render, set } = await setup([order('a', { lines: lines(1) })])
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) =>
            html`<li><ol>${each(
              read(row, (o) => o.lines),
              (line) => html`<li>${read(line, (l) => l.qty)} of ${read(row, (o) => o.label)}</li>`,
              { key: (l: Line) => l.sku },
            )}</ol></li>`,
          byId,
        )}</ul>`,
    )
    assert.deepEqual(texts(set([order('a', { lines: lines(7) })])), ['7'])
    const grown = set([order('a', { lines: [...lines(7), { sku: 'r', qty: 3 }] })])
    assert.deepEqual(
      grown.map((p) => p.op),
      ['insert'],
    )
    // The outer row, read from the inner rows.
    assert.deepEqual(
      texts(set([order('a', { label: 'A2', lines: [...lines(7), { sku: 'r', qty: 3 }] })])),
      ['A2', 'A2', 'A2'],
    )
    assert.deepEqual(
      set([]).map((p) => p.op),
      ['remove'],
    )
  })

  it('is one source of a read of several', async () => {
    const { render, set, runtime, state } = await setup([order('a')])
    render(
      (m, x) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) => html`<li>${read([row, x], (o, s) => `${o.label}:${s.on}`)}</li>`,
          byId,
        )}</ul>`,
    )
    assert.deepEqual(texts(set([order('a', { label: 'A2' })])), ['A2:false'])
    runtime.processEvent('OtherMachine', { type: 'FLIP' })
    assert.deepEqual(texts(recompute(state, 'OtherMachine', runtime)), ['A2:true'])
    assert.deepEqual(
      set([]).map((p) => p.op),
      ['remove'],
    )
  })

  it('runs the reads of the row that changed, and of no other', async () => {
    const many = Array.from({ length: 50 }, (_, i) => order(`o${i}`))
    const { render, set } = await setup(many)
    let reads = 0
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) =>
            html`<li class="${read(row, (o) => {
              reads++
              return o.status
            })}">${read(row, (o) => {
              reads++
              return o.label
            })}</li>`,
          byId,
        )}</ul>`,
    )
    selectorRuns = 0
    reads = 0
    const patches = set(many.map((o, i) => (i === 7 ? { ...o, label: 'seven' } : o)))
    assert.equal(selectorRuns, 1)
    assert.equal(reads, 2)
    assert.deepEqual(texts(patches), ['seven'])
  })

  it('keeps its reads when the row moves', async () => {
    const { render, set } = await setup([order('a'), order('b')])
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) => html`<li>${read(row, (o) => o.label)}</li>`,
          byId,
        )}</ul>`,
    )
    assert.deepEqual(
      set([order('b'), order('a')]).map((p) => p.op),
      ['move'],
    )
    assert.deepEqual(texts(set([order('b'), order('a', { label: 'A2' })])), ['A2'])
  })

  it('has its key as a string, whatever the list keyed it by, and nothing else', async () => {
    const { render } = await setup([order('a')])
    let seen: unknown
    let numeric: string | undefined
    render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.orders),
          (row) => {
            seen = row
            return html`<li data-id="${row.key}"></li>`
          },
          byId,
        )}${each(
          read(m, (s) => s.orders),
          (row) => {
            numeric = row.key
            return html`<li></li>`
          },
          { key: (o: Order) => o.label.length },
        )}</ul>`,
    )
    assert.deepEqual(Object.keys(seen as object), ['key'])
    assert.equal((seen as Entry<Order>).key, 'a')
    assert.equal(numeric, '7')
  })
})

describe('a list is live or it is not', () => {
  it('refuses a read with no key', async () => {
    const { render } = await setup([order('a')])
    assert.throws(
      () =>
        render(
          (m) =>
            html`<ul>${each(
              read(m, (s) => s.orders),
              () => html`<li></li>`,
            )}</ul>`,
        ),
      /each\(\) over a read needs a key/,
    )
  })

  it('refuses a plain array, and names map', async () => {
    const { render } = await setup([])
    assert.throws(
      () =>
        render(
          () =>
            html`<ul>${each(
              // @ts-expect-error each takes a read or a collection
              [order('a')],
              () => html`<li></li>`,
            )}</ul>`,
        ),
      /each\(\) takes a read or a collection.*rendered once with map/,
    )
  })

  it('renders a mapped array once, with reads and a live list inside its rows', async () => {
    const { render, set } = await setup([order('a')])
    const out = render(
      (m) =>
        html`<ul>${['x', 'y'].map(
          (tag, i) =>
            html`<li>${i}:${tag}<ol>${each(
              read(m, (s) => s.orders),
              (row) => html`<li>${read(row, (o) => o.label)}</li>`,
              byId,
            )}</ol></li>`,
        )}</ul>`,
    )
    assert.match(out, /<li>0:x<ol>/)
    assert.match(out, /<li>1:y<ol>/)
    assert.deepEqual(texts(set([order('a', { label: 'A2' })])), ['A2', 'A2'])
  })

  it('refuses a read of a plain value', async () => {
    const { render } = await setup([])
    assert.throws(
      () =>
        render(
          () =>
            html`<ul>${[order('a')].map(
              // @ts-expect-error a plain value is not a source
              (o) => html`<li>${read(o, (x) => x.label)}</li>`,
            )}</ul>`,
        ),
      /not a machine, an entry, a collection or a read/,
    )
  })
})

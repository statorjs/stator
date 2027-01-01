// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { when } from '../src/template/conditional.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { type ReadResult, read } from '../src/template/read.ts'
import type { HtmlFragment, InstanceOf } from '../src/template/types.ts'
import type { Patch } from '../src/wire/index.ts'
import { payload } from './helpers/payload.ts'

type Line = { sku: string; color: string; qty: number }

const Cart = defineMachine({
  name: 'CartMachine',
  lifecycle: 'session',
  events: events({
    SET: browserAllowed(payload<{ lines: Line[] }>()),
    UNITS: browserAllowed(payload<{ units: string }>()),
  }),
  context: { lines: [] as Line[], units: 'ea' },
  initial: 'idle',
  states: {
    idle: {
      on: {
        SET: (ctx, ev) => {
          ctx.lines = ev.lines
        },
        UNITS: (ctx, ev) => {
          ctx.units = ev.units
        },
      },
    },
  },
  selectors: { lines: (ctx) => ctx.lines, units: (ctx) => ctx.units },
})

type CartProxy = InstanceOf<typeof Cart>

async function setup(initial: Line[]) {
  const store = new MachineStore([Cart], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Cart])
  runtime.processEvent('CartMachine', { type: 'SET', lines: initial })
  const cart = runtime.proxyFor('CartMachine') as CartProxy
  const state = createRenderState('s1', 'GET /')
  const render = (fn: (c: CartProxy) => HtmlFragment): string =>
    runInRender(state, () => fn(cart)).html
  const send = (event: Parameters<CartProxy['send']>[0]): Patch[] => {
    runtime.processEvent('CartMachine', event)
    return recompute(state, 'CartMachine', runtime)
  }
  return { render, send }
}

const bySku = { key: (l: Line) => l.sku }
const line = (sku: string, color: string, qty = 1): Line => ({ sku, color, qty })
const values = (patches: Patch[]): unknown[] => patches.map((p) => (p as { value: unknown }).value)

/** A component that computes from a read it was given. */
const Plate = (props: { color: ReadResult<string> }): HtmlFragment =>
  html`<i style="${read(props.color, (c) => `--plate:${c}`)}">${read(props.color, (c) => c.toUpperCase())}</i>`

describe('a read of a read', () => {
  it('is live on the machine the read it was given is live on', async () => {
    const { render, send } = await setup([])
    const out = render((cart) => Plate({ color: read(cart, (c) => c.units) }))
    assert.match(out, /--plate:ea/)
    assert.match(out, /EA/)
    assert.deepEqual(values(send({ type: 'UNITS', units: 'kg' })).sort(), ['--plate:kg', 'KG'])
  })

  it('is live on the row a read of a row came from, and on no other row', async () => {
    const { render, send } = await setup([line('a', 'red'), line('b', 'blue')])
    const out = render(
      (cart) =>
        html`<ul>${each(
          read(cart, (c) => c.lines),
          (row) => html`<li>${Plate({ color: read(row, (l) => l.color) })}</li>`,
          bySku,
        )}</ul>`,
    )
    assert.match(out, /RED/)
    const patches = send({ type: 'SET', lines: [line('a', 'red'), line('b', 'teal')] })
    assert.deepEqual(values(patches).sort(), ['--plate:teal', 'TEAL'])
  })

  it('sends nothing when the value it was given changed and its own result did not', async () => {
    const { render, send } = await setup([line('a', 'red', 1)])
    render(
      (cart) =>
        html`<ul>${each(
          read(cart, (c) => c.lines),
          (row) => {
            const qty = read(row, (l) => l.qty)
            return html`<li>${read(qty, (q) => (q > 0 ? 'in' : 'out'))}</li>`
          },
          bySku,
        )}</ul>`,
    )
    assert.deepEqual(send({ type: 'SET', lines: [line('a', 'red', 5)] }), [])
    assert.deepEqual(values(send({ type: 'SET', lines: [line('a', 'red', 0)] })), ['out'])
  })

  it('is taken with other sources in one read', async () => {
    const { render, send } = await setup([line('a', 'red', 2)])
    render(
      (cart) =>
        html`<ul>${each(
          read(cart, (c) => c.lines),
          (row) => {
            const qty = read(row, (l) => l.qty)
            return html`<li>${read([qty, cart], (q, c) => `${q} ${c.units}`)}</li>`
          },
          bySku,
        )}</ul>`,
    )
    assert.deepEqual(values(send({ type: 'UNITS', units: 'kg' })), ['2 kg'])
    assert.deepEqual(values(send({ type: 'SET', lines: [line('a', 'red', 3)] })), ['3 kg'])
  })

  it('drives a when() arm and a list', async () => {
    const { render, send } = await setup([line('a', 'red', 0)])
    const out = render((cart) => {
      const lines = read(cart, (c) => c.lines)
      return html`<div>${when(
        read(lines, (ls) => ls.some((l: Line) => l.qty > 0)),
        () => html`<p>stocked</p>`,
      )}<ul>${each(
        read(lines, (ls) => ls.filter((l: Line) => l.qty > 0)),
        (row) => html`<li>${read(row, (l) => l.sku)}</li>`,
        bySku,
      )}</ul></div>`
    })
    assert.doesNotMatch(out, /stocked/)
    const ops = send({ type: 'SET', lines: [line('a', 'red', 1)] }).map((p) => p.op)
    assert.ok(ops.length >= 2, ops.join(','))
  })
})

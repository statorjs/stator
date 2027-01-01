// @env happy-dom
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { lowerTemplate } from '../src/compiler/lower.ts'
import { browserAllowed, defineMachine, events } from '../src/server/define-machine.ts'
import { MachineStore } from '../src/server/machine-store.ts'
import { recompute } from '../src/server/recompute.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { SessionRuntime } from '../src/server/session-runtime.ts'
import { InMemoryStore } from '../src/server/store.ts'
import { match, when } from '../src/template/conditional.ts'
import { defer } from '../src/template/defer.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { read } from '../src/template/read.ts'
import type { HtmlFragment, InstanceOf } from '../src/template/types.ts'
import { applyPatches } from '../src/wire/apply.ts'
import { payload } from './helpers/payload.ts'

type Row = { id: string; shown: boolean }

const Rows = defineMachine({
  name: 'LiveRows',
  lifecycle: 'session',
  events: events({
    SET: browserAllowed(payload<{ rows: Row[] }>()),
    OPEN: browserAllowed(payload<{ open: boolean }>()),
  }),
  context: { rows: [] as Row[], open: false },
  initial: 'idle',
  states: {
    idle: {
      on: {
        SET: (ctx, ev) => {
          ctx.rows = ev.rows
        },
        OPEN: (ctx, ev) => {
          ctx.open = ev.open
        },
      },
    },
  },
  selectors: { rows: (ctx) => ctx.rows, open: (ctx) => ctx.open },
})

async function setup(initial: Row[]) {
  const store = new MachineStore([Rows], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Rows])
  runtime.processEvent('LiveRows', { type: 'SET', rows: initial })
  const m = runtime.proxyFor('LiveRows') as InstanceOf<typeof Rows>
  const state = createRenderState('s1', 'GET /')
  const render = (fn: (m: InstanceOf<typeof Rows>) => HtmlFragment): string =>
    runInRender(state, () => fn(m)).html
  const send = (event: Parameters<typeof runtime.processEvent>[1]) => {
    runtime.processEvent('LiveRows', event)
    return recompute(state, 'LiveRows', runtime)
  }
  return { render, send }
}

const row = (id: string, shown = true): Row => ({ id, shown })
const byId = { key: (r: Row) => r.id }

describe('a row of a live list has an element of its own', () => {
  it('refuses a row whose root is a when(), shown or not', async () => {
    const { render } = await setup([row('a'), row('b', false)])
    assert.throws(
      () =>
        render(
          (m) =>
            html`<ul>${each(
              read(m, (s) => s.rows),
              (r) =>
                html`${when(
                  read(r, (x: Row) => x.shown),
                  () => html`<li>${r.key}</li>`,
                )}`,
              byId,
            )}</ul>`,
        ),
      /the row "a" of each\(\) has a when\(\), match\(\) or each\(\) as its root.*<li>\{when\(…\)\}<\/li>/s,
    )
  })

  it('refuses a row whose root is a match()', async () => {
    const { render } = await setup([row('a')])
    assert.throws(
      () =>
        render(
          (m) =>
            html`<ul>${each(
              read(m, (s) => s.rows),
              (r) =>
                html`${match(
                  read(r, (x: Row) => (x.shown ? 'on' : 'off')),
                  { on: () => html`<li>on</li>`, off: () => html`<li>off</li>` },
                )}`,
              byId,
            )}</ul>`,
        ),
      /has a when\(\), match\(\) or each\(\) as its root/,
    )
  })

  it('keeps later rows right when the region is inside the row’s element', async () => {
    const { render, send } = await setup([row('a'), row('b'), row('c')])
    document.body.innerHTML = render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.rows),
          (r) =>
            html`<li>${when(
              read(r, (x: Row) => x.shown),
              () => html`<b>${r.key}</b>`,
            )}</li>`,
          byId,
        )}</ul>`,
    )
    applyPatches(send({ type: 'SET', rows: [row('a', false), row('b'), row('c')] }))
    applyPatches(send({ type: 'SET', rows: [row('a', false), row('c')] }))
    const keys = Array.from(document.querySelectorAll('li')).map((li) =>
      li.getAttribute('data-stator-key'),
    )
    assert.deepEqual(keys, ['a', 'c'])
    assert.equal(document.querySelectorAll('b').length, 1)
  })

  it('still takes a row with a comment of its own before its element', async () => {
    const { render } = await setup([row('a')])
    const out = render(
      (m) =>
        html`<ul>${each(
          read(m, (s) => s.rows),
          (r) => html`<!-- a row --><li>${r.key}</li>`,
          byId,
        )}</ul>`,
    )
    assert.match(out, /<li data-stator-key="a">a<\/li>/)
  })
})

describe('a defer is not in a part of the page that is rendered again', () => {
  const refused =
    /defer\(\) is inside a when\(\) or match\(\) arm a machine drives, or a row of each\(\)/
  const loaded = () => defer(() => 'x', { ready: (v) => html`<i>${v}</i>` })

  it('throws in an arm a machine drives, open at first render', async () => {
    const { render, send } = await setup([])
    send({ type: 'OPEN', open: true })
    assert.throws(
      () =>
        render(
          (m) =>
            html`<div>${when(
              read(m, (s) => s.open),
              () => html`<p>${loaded()}</p>`,
            )}</div>`,
        ),
      refused,
    )
  })

  it('throws when the arm opens later, where it used to come back empty', async () => {
    const { render, send } = await setup([])
    render(
      (m) =>
        html`<div>${when(
          read(m, (s) => s.open),
          () => html`<p>${loaded()}</p>`,
        )}</div>`,
    )
    assert.throws(() => send({ type: 'OPEN', open: true }), refused)
  })

  it('throws in a row of a live list', async () => {
    const { render } = await setup([row('a')])
    assert.throws(
      () =>
        render(
          (m) =>
            html`<ul>${each(
              read(m, (s) => s.rows),
              () => html`<li>${loaded()}</li>`,
              byId,
            )}</ul>`,
        ),
      refused,
    )
  })

  it('is fine in a branch nothing drives, and beside a live arm', async () => {
    const { render } = await setup([])
    assert.doesNotThrow(() =>
      render(
        (m) =>
          html`<div>${when(true, () => html`<p>${loaded()}</p>`)}${when(
            read(m, (s) => s.open),
            () => html`<p>open</p>`,
          )}${loaded()}</div>`,
      ),
    )
  })

  it('is a located compile error where the compiler can see it', () => {
    const refusal = (template: string): string => {
      try {
        lowerTemplate(template)
      } catch (e) {
        return (e as Error).message
      }
      return ''
    }
    assert.match(
      refusal(
        '<div>{when(read(m, (s) => s.open), () => <p>{defer(load, { ready: (v) => <i>{v}</i> })}</p>)}</div>',
      ),
      /defer\(\) cannot appear inside an arm of a when\(\) a read drives/,
    )
    assert.match(
      refusal(
        '<ul>{each(read(m, (s) => s.rows), (r) => <li>{defer(load, { ready: (v) => <i>{v}</i> })}</li>, { key: (r) => r.id })}</ul>',
      ),
      /defer\(\) cannot appear inside a row of each\(\)/,
    )
    assert.equal(
      refusal('<div>{when(ready, () => <p>{defer(load, { ready: (v) => <i>{v}</i> })}</p>)}</div>'),
      '',
    )
  })
})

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
import { when } from '../src/template/conditional.ts'
import { each } from '../src/template/each.ts'
import { html } from '../src/template/html.ts'
import { once } from '../src/template/once.ts'
import { read } from '../src/template/read.ts'
import type { InstanceOf } from '../src/template/types.ts'
import { payload } from './helpers/payload.ts'

const FM = 'const { row } = Stator.props<{}>()\nconst attendee = roster.byId(id)\nconst total = 3\n'
const lower = (template: string): string => lowerTemplate(template, { frontmatter: FM })
const refusal = (template: string): string => {
  try {
    lower(template)
  } catch (e) {
    return (e as Error).message
  }
  return ''
}

describe('once: is the once() call it stands for', () => {
  it('gives an attribute the value of its one source', () => {
    assert.equal(
      lower('<input once:value={row.title} />'),
      'html`<input value="${once(row, (row) => (row.title))}">`',
    )
  })

  it('gives a component a prop', () => {
    assert.equal(
      lower('<Form once:name={attendee?.name} />'),
      'html`${Form({ name: once(attendee, (attendee) => (attendee?.name)) })}`',
    )
  })

  it('is the element’s content as text or as markup', () => {
    assert.equal(
      lower('<p once:text={row.title}></p>'),
      'html`<p>${once(row, (row) => (row.title))}</p>`',
    )
    assert.equal(
      lower('<p once:html={row.body} />'),
      'html`<p>${trustedMarkup(once(row, (row) => (row.body)))}</p>`',
    )
  })

  it('marks the expression as it is when there is no one source', () => {
    assert.equal(lower('<b once:title={total} />'), 'html`<b title="${once(total)}"></b>`')
    assert.equal(lower('<b once:title={a.x + b.y} />'), 'html`<b title="${once(a.x + b.y)}"></b>`')
  })

  it('sits beside a read: on the same element', () => {
    assert.equal(
      lower('<p once:text={row.t} read:class={row.c}></p>'),
      'html`<p class="${read(row, (row) => (row.c))}">${once(row, (row) => (row.t))}</p>`',
    )
  })

  it('refuses a quoted value, a read, a second value and an element with content', () => {
    assert.match(refusal('<b once:title="x" />'), /once:title takes an expression in braces/)
    assert.match(
      refusal('<b once:title={read(m, (s) => s.x)} />'),
      /once: takes a value as it is now/,
    )
    assert.match(refusal('<b title="a" once:title={row.t} />'), /<b> has title twice/)
    assert.match(refusal('<p once:text={row.t}>hi</p>'), /already has content/)
  })
})

type Row = { id: string; title: string }

const Todos = defineMachine({
  name: 'OnceTodos',
  lifecycle: 'session',
  events: events({
    RENAME: browserAllowed(payload<{ id: string; title: string }>()),
    EDIT: browserAllowed(payload<{ id: string | null }>()),
  }),
  context: { rows: [{ id: 'a', title: 'first' }] as Row[], editing: null as string | null },
  initial: 'idle',
  states: {
    idle: {
      on: {
        RENAME: (ctx, ev) => {
          const row = ctx.rows.find((r) => r.id === ev.id)
          if (row) row.title = ev.title
        },
        EDIT: (ctx, ev) => {
          ctx.editing = ev.id
        },
      },
    },
  },
  selectors: { rows: (ctx) => ctx.rows, editing: (ctx) => ctx.editing },
})

async function setup() {
  const store = new MachineStore([Todos], new InMemoryStore())
  await store.bootSharedMachines()
  const runtime = new SessionRuntime('s1', store)
  await runtime.loadGraph([Todos])
  const todos = runtime.proxyFor('OnceTodos') as InstanceOf<typeof Todos>
  const state = createRenderState('s1', 'GET /')
  const send = (event: Parameters<typeof runtime.processEvent>[1]) => {
    runtime.processEvent('OnceTodos', event)
    return recompute(state, 'OnceTodos', runtime)
  }
  return { todos, state, send }
}

describe('once()', () => {
  it('gives a value back as it is', () => {
    const value = { n: 1 }
    assert.equal(once(value), value)
    assert.equal(
      once(value, (v) => v.n + 1),
      2,
    )
  })

  it('takes a machine’s value and binds nothing', async () => {
    const { todos, state, send } = await setup()
    const out = runInRender(
      state,
      () => html`<input value="${once(todos, (t) => t.rows[0]!.title)}">`,
    )
    assert.match(out.html, /value="first"/)
    assert.equal(state.bindings.size, 0)
    assert.deepEqual(send({ type: 'RENAME', id: 'a', title: 'second' }), [])
  })

  it('takes a row’s field once, and again each time its arm is rendered', async () => {
    const { todos, state, send } = await setup()
    runInRender(
      state,
      () =>
        html`<ul>${each(
          read(todos, (t) => t.rows),
          (row) =>
            html`<li>${when(
              read(todos, (t) => t.editing === row.key),
              () => html`<input value="${once(row, (r: Row) => r.title)}">`,
            )}</li>`,
          { key: (r: Row) => r.id },
        )}</ul>`,
    )
    const opened = send({ type: 'EDIT', id: 'a' })
    assert.match(JSON.stringify(opened), /value=\\"first\\"/)
    // The field is open: a rename must not write over what is being typed.
    assert.deepEqual(send({ type: 'RENAME', id: 'a', title: 'second' }), [])
    send({ type: 'EDIT', id: null })
    const reopened = send({ type: 'EDIT', id: 'a' })
    assert.match(JSON.stringify(reopened), /value=\\"second\\"/)
  })
})

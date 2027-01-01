import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as v from 'valibot'
import {
  browserAllowed,
  createActor,
  defineMachine,
  events,
  serverOnly,
} from '../src/engine/index.ts'
import { createInstanceProxy } from '../src/server/instance-proxy.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { on } from '../src/template/directives/on.ts'
import { html } from '../src/template/html.ts'

const Desk = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: browserAllowed(v.object({ name: v.string(), seats: v.number() })),
    RENAME: browserAllowed(v.object({ id: v.string(), name: v.string() })),
    SAVED: serverOnly<{ id: string }>(),
  }),
  context: {},
  initial: 'open',
  states: { open: { on: { REGISTER: {}, RENAME: {}, SAVED: {} } } },
})

function render<T>(fn: () => T): T {
  return runInRender(createRenderState('form', 'GET /x'), fn)
}

const desk = createInstanceProxy(Desk, createActor(Desk)).proxy

function attr(out: { html: string }): Record<string, unknown> {
  const raw = /data-event-submit="([^"]*)"/.exec(out.html)?.[1]
  assert.ok(raw, out.html)
  return JSON.parse(raw.replaceAll('&quot;', '"'))
}

describe('machine.submit', () => {
  it('renders a form descriptor with the event type and no fields', () => {
    const out = render(() => html`<form ${on('submit', () => desk.submit('REGISTER'))}></form>`)
    assert.partialDeepStrictEqual(attr(out), {
      machine: 'Desk',
      event: { type: 'REGISTER' },
      form: true,
    })
  })

  it('is accepted by on:submit as written, with no function around it', () => {
    const out = render(() => html`<form ${on('submit', desk.submit('REGISTER'))}></form>`)
    assert.partialDeepStrictEqual(attr(out), { event: { type: 'REGISTER' }, form: true })
  })

  it('says so when the form asked not to be reset, and says nothing otherwise', () => {
    const kept = render(
      () =>
        html`<form ${on('submit', () => desk.submit('REGISTER', {}, { reset: false }))}></form>`,
    )
    assert.equal(attr(kept).reset, false)
    const plain = render(() => html`<form ${on('submit', () => desk.submit('REGISTER'))}></form>`)
    assert.equal('reset' in attr(plain), false)
    const asked = render(
      () => html`<form ${on('submit', () => desk.submit('REGISTER', {}, { reset: true }))}></form>`,
    )
    assert.equal('reset' in attr(asked), false)
  })

  it('carries the fields the page fixed', () => {
    const out = render(
      () => html`<form ${on('submit', () => desk.submit('RENAME', { id: 'r1' }))}></form>`,
    )
    assert.partialDeepStrictEqual(attr(out), {
      event: { type: 'RENAME', id: 'r1' },
      form: true,
    })
  })

  it('a fixed field named `type` cannot replace the event type', () => {
    const out = render(
      () =>
        html`<form ${on('submit', () => desk.submit('RENAME', { type: 'SAVED' } as never))}></form>`,
    )
    assert.equal((attr(out).event as { type: string }).type, 'RENAME')
  })

  it('refuses an event the machine does not declare', () => {
    assert.throws(
      () => render(() => desk.submit('REGISTR' as never)),
      /Desk declares no event 'REGISTR'/,
    )
  })

  it('refuses a serverOnly event', () => {
    assert.throws(() => render(() => desk.submit('SAVED')), /'SAVED' is serverOnly/)
  })

  it('send, too, is for a template: outside a render it throws and sends nothing', () => {
    const actor = createActor(Desk)
    const { proxy } = createInstanceProxy(Desk, actor)
    const before = actor.getSnapshot()
    assert.throws(
      () => proxy.send({ type: 'RENAME', id: 'r1' } as never),
      /Desk\.send\(\) was called outside a render.*dispatch\(\) in a command route/s,
    )
    assert.deepEqual(actor.getSnapshot(), before)
  })

  it('refuses to be called outside a render', () => {
    assert.throws(() => desk.submit('REGISTER'), /outside a render/)
  })

  it('is refused on an event other than submit', () => {
    assert.throws(
      () => render(() => html`<button ${on('click', () => desk.submit('REGISTER'))}></button>`),
      /on:click was given Desk\.submit\('REGISTER'\), which describes a form/,
    )
  })
})

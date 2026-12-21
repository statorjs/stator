import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as v from 'valibot'
import { createActor, defineMachine, events, serverOnly } from '../src/engine/index.ts'
import { createInstanceProxy } from '../src/server/instance-proxy.ts'
import { createRenderState, runInRender } from '../src/server/render-context.ts'
import { on } from '../src/template/directives/on.ts'
import { html } from '../src/template/html.ts'

type LooseEvent = { type: 'PING' }

const Desk = defineMachine({
  name: 'Desk',
  lifecycle: 'session',
  events: events({
    REGISTER: v.object({ name: v.string(), seats: v.number() }),
    RENAME: v.object({ id: v.string(), name: v.string() }),
    SAVED: serverOnly<{ id: string }>(),
  }),
  context: {},
  initial: 'open',
  states: { open: { on: { REGISTER: {}, RENAME: {}, SAVED: {} } } },
})

const Loose = defineMachine({
  name: 'Loose',
  lifecycle: 'session',
  events: {} as LooseEvent,
  context: {},
  initial: 'open',
  states: { open: { on: { PING: {} } } },
})

function render<T>(fn: () => T): T {
  return runInRender(createRenderState('form', 'GET /x'), fn)
}

const desk = createInstanceProxy(Desk, createActor(Desk)).proxy
const loose = createInstanceProxy(Loose, createActor(Loose)).proxy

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
      form: { reset: true },
    })
  })

  it('is accepted by on:submit as written, with no function around it', () => {
    const out = render(() => html`<form ${on('submit', desk.submit('REGISTER'))}></form>`)
    assert.partialDeepStrictEqual(attr(out), { event: { type: 'REGISTER' }, form: { reset: true } })
  })

  it('carries the fields the page fixed, and `reset: false`', () => {
    const out = render(
      () =>
        html`<form ${on('submit', () => desk.submit('RENAME', { id: 'r1' }, { reset: false }))}></form>`,
    )
    assert.partialDeepStrictEqual(attr(out), {
      event: { type: 'RENAME', id: 'r1' },
      form: { reset: false },
    })
  })

  it('a fixed field named `type` cannot replace the event type', () => {
    const out = render(
      () =>
        html`<form ${on('submit', () => desk.submit('RENAME', { type: 'SAVED' } as never))}></form>`,
    )
    assert.equal((attr(out).event as { type: string }).type, 'RENAME')
  })

  it('carries a path to go to once the event commits', () => {
    const out = render(
      () =>
        html`<form ${on('submit', desk.submit('RENAME', { id: 'r1' }, { to: '/desk' }))}></form>`,
    )
    assert.partialDeepStrictEqual(attr(out), { form: { reset: true, to: '/desk' } })
  })

  it('refuses a `to` that is not a path on this site', () => {
    for (const to of ['https://example.com', '//example.com', 'desk', '/\\example.com']) {
      assert.throws(
        () => render(() => desk.submit('REGISTER', {}, { to })),
        /`to` must be a path on this site/,
        to,
      )
    }
  })

  it('refuses a machine whose events are a type only', () => {
    assert.throws(
      () => render(() => loose.submit('PING')),
      /declares its events as a type only.*events\(\{ PING: <schema> \}\)/s,
    )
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

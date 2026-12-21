// @env happy-dom
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { init } from '../src/client/runtime.ts'
import { stubGlobal, unstubAllGlobals } from './helpers/mocks.ts'

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0))
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function mount(descriptor: object, controls: string): HTMLFormElement {
  document.body.innerHTML = `<form data-event-submit='${JSON.stringify(descriptor)}'>${controls}<button>Go</button></form>`
  init()
  return document.querySelector('form')!
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function sent(spy: { mock: { calls: Array<{ arguments: unknown[] }> } }, i = 0): any {
  const [, reqInit] = spy.mock.calls[i]!.arguments as [string, RequestInit]
  return JSON.parse(reqInit.body as string)
}

const REGISTER = { machine: 'Desk', event: { type: 'REGISTER' }, form: { reset: true } }
const CONTROLS = `<input name="name" value=""><input name="seats" type="number" value="1"><input name="updates" type="checkbox">`

beforeEach(() => {
  mock.method(console, 'error', () => {})
})

afterEach(() => {
  unstubAllGlobals()
  mock.restoreAll()
  document.body.innerHTML = ''
})

describe('a form bound with machine.submit', () => {
  it('sends its controls as the typed fields of the event', async () => {
    const form = mount(REGISTER, CONTROLS)
    const spy = mock.fn(async () => Response.json({ patches: [] }))
    stubGlobal('fetch', spy)
    form.querySelector<HTMLInputElement>('[name=name]')!.value = 'Ada'
    form.querySelector<HTMLInputElement>('[name=seats]')!.value = '3'
    form.querySelector<HTMLInputElement>('[name=updates]')!.checked = true

    submit(form)
    await flush()

    const body = sent(spy)
    assert.equal(body.machine, 'Desk')
    assert.deepEqual(body.event, { name: 'Ada', seats: 3, updates: true, type: 'REGISTER' })
    assert.equal(typeof body.eventId, 'string')
  })

  it('sends the pressed button with the fields', async () => {
    const form = mount(
      REGISTER,
      `<input name="name" value="Ada"><button name="intent" value="draft">Draft</button><button name="intent" value="publish">Publish</button>`,
    )
    const spy = mock.fn(async () => Response.json({ patches: [] }))
    stubGlobal('fetch', spy)

    const event = new Event('submit', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'submitter', { value: form.querySelectorAll('button')[1] })
    form.dispatchEvent(event)
    await flush()

    assert.deepEqual(sent(spy).event, { name: 'Ada', intent: 'publish', type: 'REGISTER' })
  })

  it('a field the page fixed wins over a control of the same name', async () => {
    const form = mount(
      { machine: 'Desk', event: { type: 'RENAME', id: 'r1' }, form: { reset: true } },
      `<input name="id" value="r2"><input name="type" value="DELETE"><input name="name" value="New">`,
    )
    const spy = mock.fn(async () => Response.json({ patches: [] }))
    stubGlobal('fetch', spy)

    submit(form)
    await flush()

    assert.deepEqual(sent(spy).event, { id: 'r1', type: 'RENAME', name: 'New' })
  })

  it('resets a committed form to its rendered values', async () => {
    const form = mount(REGISTER, CONTROLS)
    stubGlobal(
      'fetch',
      mock.fn(async () => Response.json({ patches: [] })),
    )
    const name = form.querySelector<HTMLInputElement>('[name=name]')!
    const seats = form.querySelector<HTMLInputElement>('[name=seats]')!
    name.value = 'Ada'
    seats.value = '4'

    submit(form)
    await flush()

    assert.equal(name.value, '')
    assert.equal(seats.value, '1')
  })

  it('keeps the values of a committed form bound with reset: false', async () => {
    const form = mount({ ...REGISTER, form: { reset: false } }, CONTROLS)
    stubGlobal(
      'fetch',
      mock.fn(async () => Response.json({ patches: [] })),
    )
    const name = form.querySelector<HTMLInputElement>('[name=name]')!
    name.value = 'Ada'

    submit(form)
    await flush()

    assert.equal(name.value, 'Ada')
  })

  it('shows its done:form element once committed, and hides it on the next submit', async () => {
    const form = mount(REGISTER, `${CONTROLS}<p data-stator-done-form hidden>Saved.</p>`)
    stubGlobal(
      'fetch',
      mock.fn(async () => Response.json({ patches: [] })),
    )
    const done = form.querySelector<HTMLElement>('[data-stator-done-form]')!

    submit(form)
    await flush()
    assert.equal(done.hasAttribute('hidden'), false)
    assert.equal(done.textContent, 'Saved.')

    submit(form)
    assert.equal(done.hasAttribute('hidden'), true)
    await flush()
    assert.equal(done.hasAttribute('hidden'), false)
  })

  it('does not show done:form for a refused form', async () => {
    const form = mount(REGISTER, `${CONTROLS}<p data-stator-done-form hidden>Saved.</p>`)
    stubGlobal(
      'fetch',
      mock.fn(async () =>
        Response.json(
          { patches: [], committed: false, refusal: { code: 'full' } },
          { status: 422 },
        ),
      ),
    )

    submit(form)
    await flush()

    assert.equal(form.querySelector('[data-stator-done-form]')!.hasAttribute('hidden'), true)
  })

  it('goes to the bound path once committed, and nowhere when refused', async () => {
    const form = mount({ ...REGISTER, form: { reset: false, to: '/desk?saved=1' } }, CONTROLS)
    let calls = 0
    stubGlobal(
      'fetch',
      mock.fn(async () =>
        calls++ === 0
          ? Response.json(
              { patches: [], committed: false, refusal: { code: 'full' } },
              { status: 422 },
            )
          : Response.json({ patches: [] }),
      ),
    )
    const went: string[] = []
    stubGlobal('location', {
      pathname: '/',
      search: '',
      assign: (to: string) => went.push(to),
      set href(to: string) {
        went.push(to)
      },
    })

    submit(form)
    await flush()
    assert.deepEqual(went, [])

    submit(form)
    await flush()
    assert.deepEqual(went, ['/desk?saved=1'])
  })

  it('leaves a refused form as the visitor typed it', async () => {
    const form = mount(REGISTER, CONTROLS)
    stubGlobal(
      'fetch',
      mock.fn(async () =>
        Response.json(
          { patches: [], committed: false, refusal: { code: 'duplicate' } },
          { status: 422 },
        ),
      ),
    )
    const refused: unknown[] = []
    const onRefused = (e: Event) => refused.push((e as CustomEvent).detail)
    window.addEventListener('stator:dispatch-refused', onRefused)
    const name = form.querySelector<HTMLInputElement>('[name=name]')!
    name.value = 'Ada'

    submit(form)
    await flush()
    window.removeEventListener('stator:dispatch-refused', onRefused)

    assert.equal(name.value, 'Ada')
    assert.equal(refused.length, 1)
  })

  it('shows a refusal beside its field and clears it on the next submit', async () => {
    const form = mount(
      REGISTER,
      `<input name="email"><p data-stator-error-for="email" hidden></p><p data-stator-error-form hidden></p>`,
    )
    let calls = 0
    stubGlobal(
      'fetch',
      mock.fn(async () =>
        calls++ === 0
          ? Response.json(
              {
                patches: [],
                committed: false,
                refusal: {
                  code: 'duplicate',
                  source: 'guard',
                  issues: [{ path: ['email'], message: 'That email is already registered.' }],
                },
              },
              { status: 422 },
            )
          : Response.json({ patches: [] }),
      ),
    )
    const email = form.querySelector<HTMLInputElement>('[name=email]')!
    const slot = form.querySelector<HTMLElement>('[data-stator-error-for]')!
    email.value = 'ada@example.com'

    submit(form)
    await flush()

    assert.equal(slot.textContent, 'That email is already registered.')
    assert.equal(slot.hasAttribute('hidden'), false)
    assert.equal(email.getAttribute('aria-invalid'), 'true')
    assert.equal(email.value, 'ada@example.com')

    submit(form)
    assert.equal(slot.textContent, '')
    assert.equal(slot.hasAttribute('hidden'), true)
    await flush()
    assert.equal(email.hasAttribute('aria-invalid'), false)
    assert.equal(email.value, '')
  })

  it('shows nothing in the form when no answer arrived', async () => {
    const form = mount(REGISTER, `<input name="email"><p data-stator-error-form hidden></p>`)
    stubGlobal(
      'fetch',
      mock.fn(async () => new Response('boom', { status: 500 })),
    )

    submit(form)
    await flush()

    assert.equal(form.querySelector('[data-stator-error-form]')!.hasAttribute('hidden'), true)
  })

  it('leaves the form alone when the request fails', async () => {
    const form = mount(REGISTER, CONTROLS)
    stubGlobal(
      'fetch',
      mock.fn(async () => new Response('boom', { status: 500 })),
    )
    const name = form.querySelector<HTMLInputElement>('[name=name]')!
    name.value = 'Ada'

    submit(form)
    await flush()

    assert.equal(name.value, 'Ada')
  })

  it('is pending while its POST is in flight and ignores a second submit', async () => {
    const form = mount(REGISTER, CONTROLS)
    const d = deferred<Response>()
    let calls = 0
    const spy = mock.fn(() =>
      calls++ === 0 ? d.promise : Promise.resolve(Response.json({ patches: [] })),
    )
    stubGlobal('fetch', spy)

    submit(form)
    submit(form)
    await flush()

    assert.equal(spy.mock.calls.length, 1)
    assert.equal(form.hasAttribute('data-stator-pending'), true)

    d.resolve(Response.json({ patches: [] }))
    await flush()
    assert.equal(form.hasAttribute('data-stator-pending'), false)

    submit(form)
    await flush()
    assert.equal(spy.mock.calls.length, 2)
  })

  it('a form bound with machine.send still sends the descriptor as rendered', async () => {
    const form = mount(
      { machine: 'Desk', event: { type: 'CLOSE' } },
      `<input name="name" value="x">`,
    )
    const spy = mock.fn(async () => Response.json({ patches: [] }))
    stubGlobal('fetch', spy)

    submit(form)
    await flush()

    assert.deepEqual(sent(spy).event, { type: 'CLOSE' })
    assert.equal(form.querySelector<HTMLInputElement>('[name=name]')!.value, 'x')
  })
})

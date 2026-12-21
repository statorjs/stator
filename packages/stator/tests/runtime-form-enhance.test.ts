// @env happy-dom
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { init } from '../src/client/runtime.ts'
import { compile } from '../src/compiler/compile.ts'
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

const CONTROLS = `<input name="email" value=""><p data-stator-error-for="email" hidden></p><p data-stator-error-form hidden></p>`

function mount(attr: string): HTMLFormElement {
  document.body.innerHTML = `<form ${attr} action="/contacts/save" method="post">${CONTROLS}<button>Save</button></form>`
  init()
  return document.querySelector('form')!
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

const refused = (): Response =>
  Response.json(
    {
      patches: [],
      directives: [],
      committed: false,
      refusal: {
        code: 'invalid',
        source: 'schema',
        issues: [{ path: ['email'], message: 'Not an email address.' }],
      },
    },
    { status: 422 },
  )

beforeEach(() => {
  mock.method(console, 'error', () => {})
})

afterEach(() => {
  unstubAllGlobals()
  mock.restoreAll()
  document.body.innerHTML = ''
})

describe('a form posted to a route with enhance', () => {
  it('posts its FormData and resets once the route has answered', async () => {
    const form = mount('data-stator-enhanced')
    const spy = mock.fn(async () => Response.json({ patches: [], directives: [] }))
    stubGlobal('fetch', spy)
    const email = form.querySelector<HTMLInputElement>('[name=email]')!
    email.value = 'ada@example.com'

    submit(form)
    await flush()

    const [url, reqInit] = spy.mock.calls[0]!.arguments as unknown as [string, RequestInit]
    assert.match(url, /\/contacts\/save$/)
    assert.equal((reqInit.body as FormData).get('email'), 'ada@example.com')
    assert.equal(email.value, '')
  })

  it("shows the route's refusal beside the field and keeps what was typed", async () => {
    const form = mount('data-stator-enhanced')
    stubGlobal(
      'fetch',
      mock.fn(async () => refused()),
    )
    const email = form.querySelector<HTMLInputElement>('[name=email]')!
    const slot = form.querySelector<HTMLElement>('[data-stator-error-for]')!
    email.value = 'ada'

    submit(form)
    await flush()

    assert.equal(slot.textContent, 'Not an email address.')
    assert.equal(slot.hasAttribute('hidden'), false)
    assert.equal(email.getAttribute('aria-invalid'), 'true')
    assert.equal(email.value, 'ada')
    assert.equal(form.hasAttribute('data-stator-pending'), false)
  })

  it('shows its done:form element once the route has answered', async () => {
    const form = mount('data-stator-enhanced')
    form.insertAdjacentHTML('beforeend', '<p data-stator-done-form hidden>Saved.</p>')
    let calls = 0
    stubGlobal(
      'fetch',
      mock.fn(async () => (calls++ === 0 ? refused() : Response.json({ patches: [] }))),
    )
    const done = form.querySelector('[data-stator-done-form]')!

    submit(form)
    await flush()
    assert.equal(done.hasAttribute('hidden'), true)

    submit(form)
    await flush()
    assert.equal(done.hasAttribute('hidden'), false)
  })

  it('clears the refusal on the next submit', async () => {
    const form = mount('data-stator-enhanced')
    let calls = 0
    stubGlobal(
      'fetch',
      mock.fn(async () => (calls++ === 0 ? refused() : Response.json({ patches: [] }))),
    )
    const slot = form.querySelector<HTMLElement>('[data-stator-error-for]')!

    submit(form)
    await flush()
    assert.equal(slot.hasAttribute('hidden'), false)

    submit(form)
    assert.equal(slot.textContent, '')
    assert.equal(slot.hasAttribute('hidden'), true)
    await flush()
  })

  it('shows nothing in the form for a failure that is not a refusal', async () => {
    const form = mount('data-stator-enhanced')
    stubGlobal(
      'fetch',
      mock.fn(async () => Response.json({ error: 'boom' }, { status: 500 })),
    )
    const email = form.querySelector<HTMLInputElement>('[name=email]')!
    email.value = 'ada'

    submit(form)
    await flush()

    assert.equal(form.querySelector('[data-stator-error-form]')!.hasAttribute('hidden'), true)
    assert.equal(email.value, 'ada')
  })

  it('is pending while its POST is in flight and ignores a second submit', async () => {
    const form = mount('data-stator-enhanced')
    const d = deferred<Response>()
    const spy = mock.fn(() => d.promise)
    stubGlobal('fetch', spy)

    submit(form)
    submit(form)
    await flush()

    assert.equal(spy.mock.calls.length, 1)
    assert.equal(form.hasAttribute('data-stator-pending'), true)
    d.resolve(Response.json({ patches: [] }))
    await flush()
    assert.equal(form.hasAttribute('data-stator-pending'), false)
  })

  it('still fires stator:dispatch-error for a refused route form', async () => {
    const form = mount('data-stator-enhanced')
    stubGlobal(
      'fetch',
      mock.fn(async () => refused()),
    )
    const seen: unknown[] = []
    const listener = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener('stator:dispatch-error', listener)

    submit(form)
    await flush()
    window.removeEventListener('stator:dispatch-error', listener)

    assert.partialDeepStrictEqual(seen, [{ phase: 'http', status: 422 }])
  })
})

describe('a form written data-stator-enhance', () => {
  it('keeps its values once the route has answered, and shows a refusal', async () => {
    const form = mount('data-stator-enhance')
    let calls = 0
    stubGlobal(
      'fetch',
      mock.fn(async () => (calls++ === 0 ? Response.json({ patches: [] }) : refused())),
    )
    const email = form.querySelector<HTMLInputElement>('[name=email]')!
    email.value = 'ada'

    submit(form)
    await flush()
    assert.equal(email.value, 'ada')

    submit(form)
    await flush()
    assert.equal(
      form.querySelector('[data-stator-error-for]')!.textContent,
      'Not an email address.',
    )
  })
})

describe('enhance compiles', () => {
  const page = (body: string): string => compile(`---\nconst x = 1\n---\n${body}`).serverCode

  it('renders the marker on a form', () => {
    const code = page(`<form method="post" action="/save" enhance><input name="a" /></form>`)
    assert.ok(code.includes('<form method="post" action="/save" data-stator-enhanced>'), code)
  })

  it('takes no value', () => {
    assert.throws(() => page(`<form enhance="yes"></form>`), /enhance takes no value/)
  })

  it('is an ordinary attribute on any other element', () => {
    assert.ok(page(`<div enhance></div>`).includes('<div enhance>'))
  })
})

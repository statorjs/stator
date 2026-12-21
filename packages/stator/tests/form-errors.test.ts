// @env happy-dom
import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'
import { clearErrors, showRefusal } from '../src/client/form-errors.ts'
import { compile } from '../src/compiler/compile.ts'

function form(html: string): HTMLFormElement {
  document.body.innerHTML = `<form>${html}</form>`
  return document.querySelector('form')!
}

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector<T>(sel)!

afterEach(() => {
  mock.restoreAll()
  document.body.innerHTML = ''
})

const FIELDS =
  `<input name="name"><p id="n" data-stator-error-for="name" hidden></p>` +
  `<input name="email"><p data-stator-error-for="email" hidden></p>` +
  `<p data-stator-error-form hidden></p>`

describe('showRefusal', () => {
  it("puts a field's message in its element and shows it", () => {
    const f = form(FIELDS)
    showRefusal(f, {
      code: 'duplicate',
      issues: [{ path: ['email'], message: 'That email is already registered.' }],
    })
    const slot = $('[data-stator-error-for=email]')
    assert.equal(slot.textContent, 'That email is already registered.')
    assert.equal(slot.hasAttribute('hidden'), false)
    assert.equal($('#n').hasAttribute('hidden'), true)
    assert.equal($('[data-stator-error-form]').hasAttribute('hidden'), true)
  })

  it('marks the control invalid, describes it by the message and focuses the first', () => {
    const f = form(FIELDS)
    showRefusal(f, {
      code: 'invalid',
      issues: [
        { path: ['email'], message: 'Not an email.' },
        { path: ['name'], message: 'Required.' },
      ],
    })
    const name = $<HTMLInputElement>('[name=name]')
    const email = $<HTMLInputElement>('[name=email]')
    assert.equal(name.getAttribute('aria-invalid'), 'true')
    assert.equal(name.getAttribute('aria-describedby'), 'n')
    const id = $('[data-stator-error-for=email]').id
    assert.match(id, /^stator-error-\d+$/)
    assert.equal(email.getAttribute('aria-describedby'), id)
    assert.equal(document.activeElement, name)
  })

  it('keeps a description the control already had, and takes only its own back', () => {
    const f = form(
      `<input name="email" aria-describedby="hint"><p id="hint">Work address</p><p id="e" data-stator-error-for="email" hidden></p>`,
    )
    showRefusal(f, { code: 'invalid', issues: [{ path: ['email'], message: 'Bad.' }] })
    assert.equal($('[name=email]').getAttribute('aria-describedby'), 'hint e')
    clearErrors(f)
    assert.equal($('[name=email]').getAttribute('aria-describedby'), 'hint')
    assert.equal($('[name=email]').hasAttribute('aria-invalid'), false)
    assert.equal($('#e').textContent, '')
    assert.equal($('#e').hasAttribute('hidden'), true)
  })

  it('shows the first issue when a field has several', () => {
    const f = form(FIELDS)
    showRefusal(f, {
      code: 'invalid',
      issues: [
        { path: ['email'], message: 'First.' },
        { path: ['email'], message: 'Second.' },
      ],
    })
    assert.equal($('[data-stator-error-for=email]').textContent, 'First.')
  })

  it('reports through the browser when a field has no element, until it changes', () => {
    const f = form(`<input name="seats" type="number">`)
    const seats = $<HTMLInputElement>('[name=seats]')
    const report = mock.method(seats, 'reportValidity', () => false)
    showRefusal(f, { code: 'full', issues: [{ path: ['seats'], message: 'Only 2 left.' }] })
    assert.equal(seats.validationMessage, 'Only 2 left.')
    assert.equal(seats.getAttribute('aria-invalid'), 'true')
    assert.equal(report.mock.calls.length, 1)

    seats.dispatchEvent(new Event('input', { bubbles: true }))
    assert.equal(seats.validationMessage, '')
    assert.equal(seats.hasAttribute('aria-invalid'), false)
  })

  it('puts the refusal message in the form element', () => {
    const f = form(FIELDS)
    showRefusal(f, { code: 'closed', message: 'Registration has closed.' })
    const slot = $('[data-stator-error-form]')
    assert.equal(slot.textContent, 'Registration has closed.')
    assert.equal(slot.hasAttribute('hidden'), false)
  })

  it('shows a default in the form element when there is nothing else to show', () => {
    const f = form(FIELDS)
    showRefusal(f, { code: 'closed' })
    assert.equal($('[data-stator-error-form]').textContent, 'That could not be submitted.')
    showRefusal(f, undefined)
    assert.equal($('[data-stator-error-form]').textContent, 'That could not be submitted.')
  })

  it("uses the form element's rendered text as the default", () => {
    const f = form(`<input name="name"><p data-stator-error-form hidden>Please try again.</p>`)
    clearErrors(f)
    assert.equal($('[data-stator-error-form]').textContent, '')
    showRefusal(f, { code: 'closed' })
    assert.equal($('[data-stator-error-form]').textContent, 'Please try again.')
    showRefusal(f, { code: 'closed', message: 'Closed.' })
    assert.equal($('[data-stator-error-form]').textContent, 'Closed.')
  })

  it('shows no default when a field message was shown', () => {
    const f = form(FIELDS)
    showRefusal(f, { code: 'invalid', issues: [{ path: ['name'], message: 'Required.' }] })
    assert.equal($('[data-stator-error-form]').hasAttribute('hidden'), true)
  })

  it('puts an issue the form has no field for in the form element', () => {
    const f = form(FIELDS)
    showRefusal(f, { code: 'invalid', issues: [{ path: ['coupon'], message: 'Unknown coupon.' }] })
    assert.equal($('[data-stator-error-form]').textContent, 'Unknown coupon.')
  })

  it('finds a nested field by its dotted name, and a list item by its list', () => {
    const f = form(
      `<input name="address.city"><p id="c" data-stator-error-for="address.city" hidden></p>` +
        `<input name="tags[]"><p id="t" data-stator-error-for="tags" hidden></p>`,
    )
    showRefusal(f, {
      code: 'invalid',
      issues: [
        { path: ['address', 'city'], message: 'Unknown city.' },
        { path: ['tags', 1], message: 'Too long.' },
      ],
    })
    assert.equal($('#c').textContent, 'Unknown city.')
    assert.equal($('#t').textContent, 'Too long.')
    assert.equal($('[name="tags[]"]').getAttribute('aria-describedby'), 't')
  })

  it('a second refusal replaces the first', () => {
    const f = form(FIELDS)
    showRefusal(f, { code: 'invalid', issues: [{ path: ['name'], message: 'Required.' }] })
    showRefusal(f, { code: 'invalid', issues: [{ path: ['email'], message: 'Bad.' }] })
    assert.equal($('#n').textContent, '')
    assert.equal($('#n').hasAttribute('hidden'), true)
    assert.equal($('[name=name]').hasAttribute('aria-invalid'), false)
    assert.equal($('[data-stator-error-for=email]').textContent, 'Bad.')
  })
})

describe('error: directives compile', () => {
  const page = (body: string): string => compile(`---\nconst x = 1\n---\n${body}`).serverCode

  it('error:for and error:form render hidden marked elements', () => {
    const code = page(`<form><p error:for="email"></p><p error:form></p></form>`)
    assert.ok(code.includes('<p data-stator-error-for="email" hidden></p>'), code)
    assert.ok(code.includes('<p data-stator-error-form hidden></p>'), code)
  })

  it('error:for takes an expression', () => {
    const code = page(`<p error:for={props.error}></p>`)
    assert.ok(code.includes('data-stator-error-for="${props.error}" hidden'), code)
  })

  it('done:form renders a hidden marked element that keeps its text', () => {
    const code = page(`<form><p role="status" done:form>Saved.</p></form>`)
    assert.ok(code.includes('<p role="status" data-stator-done-form hidden>Saved.</p>'), code)
    assert.throws(() => page(`<p done:form="x"></p>`), /done:form takes no value/)
    assert.throws(() => page(`<p done:field></p>`), /done:field is not a directive/)
  })

  it('refuses error:for with no field, error:form with a value, and any other name', () => {
    assert.throws(() => page(`<p error:for></p>`), /error:for names a field/)
    assert.throws(() => page(`<p error:form="x"></p>`), /error:form takes no value/)
    assert.throws(() => page(`<p error:field="x"></p>`), /error:field is not a directive/)
  })
})

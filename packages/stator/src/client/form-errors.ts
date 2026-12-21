import type { Refusal } from '../engine/index.ts'

/**
 * Show the answer to a refused form in the form itself. A refusal is the
 * answer to one submit and is not state: it is written into the DOM here and
 * cleared when the form is submitted again.
 *
 *   - An element marked `error:for="email"` gets the message of the issue
 *     whose path is that field. It is hidden while it has nothing to say.
 *   - The field's control gets `aria-invalid` and is described by the message,
 *     and the first invalid control is focused.
 *   - A field with an issue and no element for it reports through the
 *     browser's own validation bubble.
 *   - An element marked `error:form` gets the refusal's message. When nothing
 *     else could be shown it gets a default: the text it was rendered with,
 *     or a plain sentence.
 *   - An element marked `done:form` is shown once the form is accepted.
 */

const FOR = 'data-stator-error-for'
const FORM = 'data-stator-error-form'
const DONE = 'data-stator-done-form'
const DEFAULT_MESSAGE = 'That could not be submitted.'

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

/** What one refusal changed in a form, so the next submit can take it back. */
interface Shown {
  /** Controls marked invalid, each with the id added to its description. */
  marked: Map<Control, string | undefined>
  /** Controls given a custom validity message. */
  native: Set<Control>
}

const shown = new WeakMap<HTMLFormElement, Shown>()
/** The text an `error:form` element was rendered with: the app's own default. */
const rendered = new WeakMap<Element, string>()
let ids = 0

export function clearErrors(form: HTMLFormElement): void {
  for (const slot of slotsOf(form)) {
    if (slot.hasAttribute(FORM)) remember(slot)
    slot.textContent = ''
    slot.setAttribute('hidden', '')
  }
  for (const el of Array.from(form.querySelectorAll(`[${DONE}]`))) el.setAttribute('hidden', '')
  const was = shown.get(form)
  if (!was) return
  shown.delete(form)
  for (const [control, id] of was.marked) {
    control.removeAttribute('aria-invalid')
    if (id !== undefined) describe(control, id, false)
  }
  for (const control of was.native) control.setCustomValidity('')
}

/** Show the form's `done:form` elements: it was accepted. They hold the
 *  author's text and are hidden again when the form is next submitted. */
export function showDone(form: HTMLFormElement): void {
  for (const el of Array.from(form.querySelectorAll(`[${DONE}]`))) el.removeAttribute('hidden')
}

/** Show why a submit did not commit. `refusal` is absent when the machine
 *  gave no reason: the event had no transition where the machine stood. */
export function showRefusal(form: HTMLFormElement, refusal: Refusal | undefined): void {
  clearErrors(form)
  const now: Shown = { marked: new Map(), native: new Set() }
  shown.set(form, now)
  const slots = slotsOf(form)
  const unplaced: string[] = []

  for (const issue of refusal?.issues ?? []) {
    const slot = find(issue.path, (name) => slots.find((s) => s.getAttribute(FOR) === name))
    const control = find(issue.path, (name) => controlNamed(form, name))
    if (!slot && !control) {
      unplaced.push(issue.message)
      continue
    }
    if (slot) {
      // The first issue for a field is the one shown.
      if (slot.textContent === '') {
        slot.textContent = issue.message
        slot.removeAttribute('hidden')
      }
      if (control && !now.marked.has(control)) {
        if (!slot.id) slot.id = `stator-error-${++ids}`
        control.setAttribute('aria-invalid', 'true')
        describe(control, slot.id, true)
        now.marked.set(control, slot.id)
      }
    } else if (control && !now.marked.has(control)) {
      control.setAttribute('aria-invalid', 'true')
      control.setCustomValidity(issue.message)
      now.marked.set(control, undefined)
      now.native.add(control)
      // A custom message makes the control invalid, and the browser will not
      // submit an invalid form. It goes as soon as the visitor changes it.
      const forget = (): void => {
        control.setCustomValidity('')
        control.removeAttribute('aria-invalid')
        now.native.delete(control)
        now.marked.delete(control)
      }
      control.addEventListener('input', forget, { once: true })
      control.addEventListener('change', forget, { once: true })
    }
  }

  const placed = now.marked.size > 0 || slots.some((s) => s.hasAttribute(FOR) && !s.hidden)
  const formSlot = slots.find((s) => s.hasAttribute(FORM))
  if (formSlot) {
    const message =
      refusal?.message ?? unplaced[0] ?? (placed ? '' : rendered.get(formSlot) || DEFAULT_MESSAGE)
    if (message !== '') {
      formSlot.textContent = message
      formSlot.removeAttribute('hidden')
    }
  }

  const first = Array.from(form.elements).find((el) => now.marked.has(el as Control)) as
    | Control
    | undefined
  if (!first) return
  if (now.native.has(first)) first.reportValidity()
  else first.focus()
}

function slotsOf(form: HTMLFormElement): HTMLElement[] {
  return Array.from(form.querySelectorAll<HTMLElement>(`[${FOR}], [${FORM}]`))
}

function remember(slot: Element): void {
  if (!rendered.has(slot)) rendered.set(slot, (slot.textContent ?? '').trim())
}

/** Look a path up as a field name, then as each shorter one: an issue at
 *  `['guests', 2, 'name']` belongs to `guests.2.name` if the form has it, and
 *  to `guests` if that is all the form has. */
function find<T>(
  path: ReadonlyArray<string | number>,
  lookup: (name: string) => T | undefined,
): T | undefined {
  for (let end = path.length; end > 0; end--) {
    const hit = lookup(path.slice(0, end).join('.'))
    if (hit) return hit
  }
  return undefined
}

function controlNamed(form: HTMLFormElement, name: string): Control | undefined {
  for (const el of Array.from(form.elements)) {
    const tag = el.tagName
    if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') continue
    const control = el as Control
    if (control.name === name || control.name === `${name}[]`) return control
  }
  return undefined
}

/** Add or remove one id in a control's `aria-describedby`, keeping the rest. */
function describe(control: Control, id: string, on: boolean): void {
  const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
  const next = on ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id)
  if (next.length > 0) control.setAttribute('aria-describedby', next.join(' '))
  else control.removeAttribute('aria-describedby')
}

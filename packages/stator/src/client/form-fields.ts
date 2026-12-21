/**
 * Read a form's controls into the payload of a machine event. The control
 * decides the type of what it sends, so the event's schema keeps its natural
 * shape (`seats: v.number()`) and the same event can come from a form, an
 * island or server code.
 *
 *   - `type="number"` and `type="range"` send a number. An empty one sends
 *     nothing, so an optional number stays optional.
 *   - `type="checkbox"` sends a boolean. Several checkboxes that share a name
 *     send the list of the checked ones' values.
 *   - `type="radio"` sends the checked value, and nothing when none is checked.
 *   - `<select>` sends a string, and `<select multiple>` a list.
 *   - Every other control sends its string, the empty string included.
 *   - `name="address.city"` builds an object and `name="tags[]"` a list.
 *   - The button that submitted the form sends its `name` and `value`. No
 *     other button sends anything.
 *   - A disabled control, a control with no name and a file input send
 *     nothing.
 */

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

const BUTTON_TYPES = new Set(['submit', 'button', 'reset', 'image'])

/** Keys that would reach an object's prototype if a name were used as a path. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

export function readFields(
  form: HTMLFormElement,
  submitter?: HTMLElement | null,
): Record<string, unknown> {
  const controls = controlsOf(form)
  const checkboxes = new Map<string, number>()
  for (const el of controls) {
    if (isCheckbox(el)) checkboxes.set(el.name, (checkboxes.get(el.name) ?? 0) + 1)
  }

  const out: Record<string, unknown> = {}
  for (const el of controls) {
    const list = el.name.endsWith('[]')
    const path = (list ? el.name.slice(0, -2) : el.name).split('.')
    if (path.some((key) => key === '' || UNSAFE.has(key))) continue

    if (isCheckbox(el)) {
      // One checkbox is a yes or no. Several under one name are a choice of
      // many, and so is one whose name says it is a list.
      if (list || (checkboxes.get(el.name) ?? 0) > 1) {
        const values = listAt(out, path)
        if (el.checked) values.push(el.value)
      } else {
        put(out, path, el.checked)
      }
      continue
    }

    const value = sentBy(el)
    if (value === undefined) continue
    if (list) listAt(out, path).push(...(Array.isArray(value) ? value : [value]))
    else put(out, path, value)
  }
  // The button that was pressed sends its name and value, as it does in a
  // form the browser submits. No other button sends anything.
  const pressed = submitter as HTMLButtonElement | null | undefined
  if (pressed?.name && !pressed.disabled) {
    const path = pressed.name.split('.')
    if (!path.some((key) => key === '' || UNSAFE.has(key))) put(out, path, pressed.value)
  }
  return out
}

function controlsOf(form: HTMLFormElement): Control[] {
  const found: Control[] = []
  for (const el of Array.from(form.elements)) {
    const tag = el.tagName
    if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') continue
    const control = el as Control
    if (!control.name || control.disabled || control.closest('fieldset[disabled]')) continue
    if (tag === 'INPUT') {
      const type = (control as HTMLInputElement).type
      if (BUTTON_TYPES.has(type) || type === 'file') continue
    }
    found.push(control)
  }
  return found
}

function isCheckbox(el: Control): el is HTMLInputElement {
  return el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'checkbox'
}

/** What one control sends, or `undefined` when it sends nothing. */
function sentBy(el: Control): unknown {
  if (el.tagName === 'SELECT') {
    const select = el as HTMLSelectElement
    if (!select.multiple) return select.value
    return Array.from(select.options)
      .filter((option) => option.selected)
      .map((option) => option.value)
  }
  if (el.tagName === 'TEXTAREA') return el.value
  const input = el as HTMLInputElement
  switch (input.type) {
    case 'number':
    case 'range': {
      if (input.value === '') return undefined
      const n = Number(input.value)
      return Number.isNaN(n) ? undefined : n
    }
    case 'radio':
      return input.checked ? input.value : undefined
    default:
      return input.value
  }
}

/** The object a path's last key belongs to, made on the way down. `undefined`
 *  when a shorter name already put a value where an object is needed. */
function parentOf(
  out: Record<string, unknown>,
  path: string[],
): Record<string, unknown> | undefined {
  let at = out
  for (const key of path.slice(0, -1)) {
    const next = Object.hasOwn(at, key) ? at[key] : undefined
    if (next === undefined) {
      const made: Record<string, unknown> = {}
      at[key] = made
      at = made
    } else if (typeof next === 'object' && next !== null && !Array.isArray(next)) {
      at = next as Record<string, unknown>
    } else {
      return undefined
    }
  }
  return at
}

function put(out: Record<string, unknown>, path: string[], value: unknown): void {
  const parent = parentOf(out, path)
  if (parent) parent[path[path.length - 1] as string] = value
}

/** The list at a path, made empty if it is not there yet, so a group with
 *  nothing checked still sends `[]`. */
function listAt(out: Record<string, unknown>, path: string[]): unknown[] {
  const parent = parentOf(out, path)
  if (!parent) return []
  const key = path[path.length - 1] as string
  const held = Object.hasOwn(parent, key) ? parent[key] : undefined
  if (Array.isArray(held)) return held
  const made: unknown[] = []
  parent[key] = made
  return made
}

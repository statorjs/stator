/**
 * Read the forms of a template that are bound with `machine.submit(...)`, and
 * work out what each one sends: the names of its controls and the type each
 * control produces. The virtual TSX turns that into two calls TypeScript
 * checks against the event, so a control the event has no field for, a field
 * with no control and a control of the wrong type are errors on the control.
 *
 * The rules for what a control sends are the page runtime's
 * (`client/form-fields.ts`). The two must agree.
 *
 * A form has no static shape when a control's name is an expression, a
 * control takes a spread, or a control is rendered inside a callback (a
 * `.map(...)` or an `each`). Such a form is reported as `dynamic` and is not
 * checked.
 */

import ts from 'typescript'

/** A position in the scanned text. */
type Offset = number

export interface FormField {
  /** Where this segment of the name is written, for a diagnostic. */
  at: Offset
  /** The TypeScript type the control sends. Absent on an object. */
  type?: string
  /** The fields under a dotted name. */
  fields?: Map<string, FormField>
}

export interface ScannedForm {
  /** The `on:submit` expression, as written. */
  expr: { start: Offset; end: Offset }
  /** The `form` tag name. */
  tag: { start: Offset; end: Offset }
  fields: Map<string, FormField>
  /** The components rendered in the form, each by its tag name. A component
   *  says in its type which controls it always renders. */
  components: { start: Offset; end: Offset }[]
  /** Set when the form cannot be checked, at the control that makes it so. */
  dynamic?: Offset
}

const BUTTONS = new Set(['submit', 'button', 'reset', 'image'])
const NUMERIC = new Set(['number', 'range'])

interface Control {
  name: string
  at: Offset
  /** `any` for a control whose type cannot be read. */
  kind: 'text' | 'number' | 'checkbox' | 'radio' | 'select' | 'button' | 'any'
  /** A radio's or checkbox's `value`, or a select's option values, when
   *  every one is a literal. */
  values?: string[]
  multiple?: boolean
}

/** Scan TSX that holds a template's markup inside a fragment. `text` is the
 *  markup, and every offset returned is an offset into it. */
export function scanForms(text: string): ScannedForm[] {
  const prefix = 'const __t = (<>'
  const sf = ts.createSourceFile(
    'forms.tsx',
    `${prefix}${text}</>);`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const at = (pos: number): Offset => pos - prefix.length
  const forms: ScannedForm[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && tagName(node.openingElement, sf) === 'form') {
      forms.push(...readForm(node, sf, at))
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return forms
}

function tagName(el: ts.JsxOpeningLikeElement, sf: ts.SourceFile): string {
  return el.tagName.getText(sf)
}

function attrsOf(el: ts.JsxOpeningLikeElement): ts.JsxAttribute[] {
  return el.attributes.properties.filter(ts.isJsxAttribute)
}

function attrNamed(
  el: ts.JsxOpeningLikeElement,
  name: string,
  sf: ts.SourceFile,
): ts.JsxAttribute | undefined {
  return attrsOf(el).find((a) => a.name.getText(sf) === name)
}

/** A literal attribute's text: `name="email"` or `name={'email'}`. */
function literalOf(attr: ts.JsxAttribute | undefined): ts.StringLiteralLike | undefined {
  const init = attr?.initializer
  if (!init) return undefined
  if (ts.isStringLiteral(init)) return init
  if (ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression)) {
    return init.expression
  }
  return undefined
}

/** The calls in `on:submit={desk.submit(...)}`, `on:submit={() => desk.submit(...)}`
 *  or a conditional between several (`id ? desk.submit('UPDATE', { id }) :
 *  desk.submit('REGISTER')`). One form is checked against each. */
function submitCalls(form: ts.JsxElement, sf: ts.SourceFile): ts.Expression[] {
  const init = attrNamed(form.openingElement, 'on:submit', sf)?.initializer
  if (!init || !ts.isJsxExpression(init) || !init.expression) return []
  const calls: ts.Expression[] = []
  const read = (node: ts.Expression): void => {
    let expr = node
    while (ts.isParenthesizedExpression(expr)) expr = expr.expression
    if (ts.isArrowFunction(expr) && !ts.isBlock(expr.body)) {
      read(expr.body)
      return
    }
    if (ts.isConditionalExpression(expr)) {
      read(expr.whenTrue)
      read(expr.whenFalse)
      return
    }
    if (
      ts.isCallExpression(expr) &&
      ts.isPropertyAccessExpression(expr.expression) &&
      expr.expression.name.text === 'submit'
    ) {
      calls.push(expr)
    }
  }
  read(init.expression)
  return calls
}

/**
 * The controls a component's template always renders outside a form of its
 * own, for a form in the template that renders the component. `undefined`
 * when it renders none, or when which it renders cannot be read.
 */
export function scanControls(text: string): Map<string, FormField> | undefined {
  const prefix = 'const __t = (<>'
  const sf = ts.createSourceFile(
    'controls.tsx',
    `${prefix}${text}</>);`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )
  const found = collect(sf, undefined, sf, (pos) => pos - prefix.length)
  if (found.dynamic !== undefined || found.controls.length === 0) return undefined
  return fieldsOf(found.controls)
}

/** A form's fields as a type, for a component's type to carry. */
export function fieldsType(fields: Map<string, FormField>): string {
  const parts = [...fields].map(
    ([key, field]) =>
      `${JSON.stringify(key)}: ${field.fields ? fieldsType(field.fields) : field.type}`,
  )
  return `{ ${parts.join('; ')} }`
}

/** The controls under `root`, leaving out any inside a form of their own. */
function collect(
  root: ts.Node,
  form: ts.JsxElement | undefined,
  sf: ts.SourceFile,
  at: (pos: number) => Offset,
): { controls: Control[]; components: { start: Offset; end: Offset }[]; dynamic?: Offset } {
  const controls: Control[] = []
  const components: { start: Offset; end: Offset }[] = []
  let dynamic: Offset | undefined

  const visit = (node: ts.Node, inCallback: boolean): void => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      ts.forEachChild(node, (child) => visit(child, true))
      return
    }
    const el = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : undefined
    if (el) {
      const tag = tagName(el, sf)
      // A form inside a form is its own form.
      if (tag === 'form' && node !== form) return
      // A component with no name of its own may render controls, which its
      // type says.
      if (/^[A-Z]/.test(tag) && !attrNamed(el, 'name', sf) && !inCallback) {
        components.push({ start: at(el.tagName.getStart(sf)), end: at(el.tagName.getEnd()) })
      }
      const isControl =
        tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'button'
      const isComponent = /^[A-Z]/.test(tag)
      if (isControl || isComponent) {
        const nameAttr = attrNamed(el, 'name', sf)
        const name = literalOf(nameAttr)
        const spread = el.attributes.properties.some(ts.isJsxSpreadAttribute)
        if (isControl && (spread || (nameAttr && !name) || (inCallback && nameAttr))) {
          dynamic ??= at(el.tagName.getStart(sf))
        } else if (name && name.text !== '' && !attrNamed(el, 'disabled', sf)) {
          const control = isControl
            ? readControl(node as ts.JsxElement | ts.JsxSelfClosingElement, el, tag, sf)
            : { kind: 'any' as const }
          if (control) controls.push({ name: name.text, at: at(name.getStart(sf) + 1), ...control })
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, inCallback))
  }
  ts.forEachChild(root, (child) => {
    if (!form || child !== form.openingElement) visit(child, false)
  })
  return { controls, components, ...(dynamic !== undefined ? { dynamic } : {}) }
}

function readForm(
  form: ts.JsxElement,
  sf: ts.SourceFile,
  at: (pos: number) => Offset,
): ScannedForm[] {
  const calls = submitCalls(form, sf)
  if (calls.length === 0) return []
  const { controls, components, dynamic } = collect(form, form, sf, at)

  const tag = form.openingElement.tagName
  return calls.map((call) => ({
    expr: { start: at(call.getStart(sf)), end: at(call.getEnd()) },
    tag: { start: at(tag.getStart(sf)), end: at(tag.getEnd()) },
    fields: dynamic === undefined ? fieldsOf(controls) : new Map(),
    components,
    ...(dynamic !== undefined ? { dynamic } : {}),
  }))
}

function readControl(
  node: ts.JsxElement | ts.JsxSelfClosingElement,
  el: ts.JsxOpeningLikeElement,
  tag: string,
  sf: ts.SourceFile,
): Omit<Control, 'name' | 'at'> | undefined {
  if (tag === 'textarea') return { kind: 'text' }
  if (tag === 'button') {
    // Only a submit button can be what submitted the form.
    const type = attrNamed(el, 'type', sf)
      ? literalOf(attrNamed(el, 'type', sf))?.text.toLowerCase()
      : 'submit'
    return type === 'submit' ? submitButton(el, sf, true) : undefined
  }
  if (tag === 'select') {
    const multiple = attrNamed(el, 'multiple', sf) !== undefined
    const values = optionValues(node, sf)
    return { kind: 'select', multiple, ...(values ? { values } : {}) }
  }
  const typeAttr = attrNamed(el, 'type', sf)
  const type = typeAttr ? literalOf(typeAttr)?.text.toLowerCase() : 'text'
  if (type === undefined) return { kind: 'any' }
  if (type === 'submit') return submitButton(el, sf, false)
  if (BUTTONS.has(type) || type === 'file') return undefined
  if (NUMERIC.has(type)) return { kind: 'number' }
  if (type === 'checkbox' || type === 'radio') {
    const value = literalOf(attrNamed(el, 'value', sf))
    return { kind: type, ...(value ? { values: [value.text] } : {}) }
  }
  return { kind: 'text' }
}

/** A named submit button sends its `value` when it is the one pressed. A
 *  `<button>` with no `value` sends the empty string, and an `<input>` with
 *  none sends the browser's own label, which cannot be known here. */
function submitButton(
  el: ts.JsxOpeningLikeElement,
  sf: ts.SourceFile,
  emptyWhenUnset: boolean,
): Omit<Control, 'name' | 'at'> {
  const attr = attrNamed(el, 'value', sf)
  const value = literalOf(attr)
  if (value) return { kind: 'button', values: [value.text] }
  return { kind: 'button', ...(!attr && emptyWhenUnset ? { values: [''] } : {}) }
}

/** A select's option values, when its options are written out with literal
 *  `value`s and nothing else renders options. */
function optionValues(node: ts.Node, sf: ts.SourceFile): string[] | undefined {
  const values: string[] = []
  let known = true
  const visit = (n: ts.Node): void => {
    if (ts.isJsxExpression(n) && n.expression) {
      known = false
      return
    }
    const el = ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : undefined
    if (el && tagName(el, sf) === 'option') {
      const value = literalOf(attrNamed(el, 'value', sf))
      if (value) values.push(value.text)
      else known = false
      return
    }
    ts.forEachChild(n, visit)
  }
  if (ts.isJsxElement(node)) for (const child of node.children) visit(child)
  return known && values.length > 0 ? values : undefined
}

/** The union of a control's literal values. When they are not all written
 *  out (options from a `.map(...)`, a `value` that is an expression) the
 *  control could send anything the event accepts, so its type is not
 *  compared. */
function union(values: string[] | undefined): string {
  if (!values || values.length === 0) return 'any'
  return [...new Set(values)].map((v) => JSON.stringify(v)).join(' | ')
}

/** The type the controls that share one name send together. */
function typeOf(group: Control[], list: boolean): string {
  const first = group[0] as Control
  if (group.some((c) => c.kind === 'any')) return 'any'
  const every = (kind: Control['kind']): boolean => group.every((c) => c.kind === kind)
  const literals = (): string[] | undefined =>
    group.every((c) => c.values) ? group.flatMap((c) => c.values ?? []) : undefined
  const wrap = (t: string): string => `Array<${t}>`

  if (every('checkbox')) {
    return list || group.length > 1 ? wrap(union(literals())) : 'boolean'
  }
  if (every('radio') || every('button')) {
    const t = union(literals())
    return list ? wrap(t) : t
  }
  if (group.length === 1 || list) {
    const one = (c: Control): string =>
      c.kind === 'number' ? 'number' : c.kind === 'select' ? union(c.values) : 'string'
    if (!list) return first.kind === 'select' && first.multiple ? wrap(one(first)) : one(first)
    return wrap([...new Set(group.map(one))].join(' | '))
  }
  // Several controls under one plain name: the last one's value is sent.
  return 'any'
}

function fieldsOf(controls: Control[]): Map<string, FormField> {
  const groups = new Map<string, Control[]>()
  for (const c of controls) {
    const group = groups.get(c.name)
    if (group) group.push(c)
    else groups.set(c.name, [c])
  }

  const root = new Map<string, FormField>()
  for (const [name, group] of groups) {
    const list = name.endsWith('[]')
    const path = (list ? name.slice(0, -2) : name).split('.')
    if (path.some((key) => key === '')) continue
    let fields = root
    let offset = (group[0] as Control).at
    for (const [i, key] of path.entries()) {
      const last = i === path.length - 1
      const held = fields.get(key)
      if (last) {
        if (!held) fields.set(key, { at: offset, type: typeOf(group, list) })
        break
      }
      if (held && !held.fields) break
      const next = held ?? { at: offset, fields: new Map<string, FormField>() }
      if (!held) fields.set(key, next)
      fields = next.fields as Map<string, FormField>
      offset += key.length + 1
    }
  }
  return root
}

import {
  allocSlotId,
  type RenderState,
  registerBinding,
  requireCurrentRenderState,
} from '../server/render-context.ts'
import { attrValue, sanitizeAttr, textValue } from '../wire/attr-value.ts'
import { escapeAttribute, escapeText, HtmlBuilder, type ValuePosition } from './parser.ts'
import { createHtmlFragment, type HtmlFragment, isHtmlFragment } from './types.ts'

/**
 * Wrap a trusted HTML string so it's emitted **verbatim** — bypassing the text
 * auto-escaping that `{value}` interpolation otherwise applies. The server
 * analog of `set:html` / `dangerouslySetInnerHTML`.
 *
 * The string is injected unescaped: only pass markup you constructed or fully
 * trust, never unsanitized user input. Typical use is a serialized data block
 * (e.g. `<script type="application/ld+json">`) where the payload is already
 * escaped for its context.
 */
export function raw(html: string): HtmlFragment {
  return createHtmlFragment(html)
}

/** @internal What `read:html={expr}` wraps its expression in: the value as
 *  markup, and nothing for a value that is not there. */
export function trustedMarkup(value: unknown): HtmlFragment {
  return createHtmlFragment(value == null || value === false ? '' : String(value))
}

const OWN_CONTENT = Symbol.for('stator.ownContent')

interface OwnContent {
  readonly [OWN_CONTENT]: true
  read: unknown
}

/** @internal What `read:text` and `read:html` lower to: a read that is the
 *  whole content of the element it is written on. */
export function ownContent(read: unknown): OwnContent {
  return { [OWN_CONTENT]: true, read }
}

import { isBranchResult } from './conditional.ts'
import { isDeferResult } from './defer.ts'
import {
  type DirectiveContext,
  type DirectiveInvocation,
  isDirectiveInvocation,
} from './directives/core.ts'
import { type ItemReadResult, isEachResult, isItemReadResult } from './each.ts'
import { isReadResult, type ReadResult } from './read.ts'

export function html(strings: TemplateStringsArray, ...values: unknown[]): HtmlFragment {
  const state = requireCurrentRenderState()
  const builder = new HtmlBuilder(state)

  for (let i = 0; i < strings.length; i++) {
    builder.pushStatic(strings[i]!)
    if (i < values.length) {
      processValue(builder, state, values[i])
    }
  }

  return createHtmlFragment(builder.toString())
}

function processValue(builder: HtmlBuilder, state: RenderState, value: unknown): void {
  const pos = builder.positionForValue()
  if (pos.kind === 'invalid') {
    throw new Error(`stator: ${pos.reason}`)
  }

  if (isDirectiveInvocation(value)) {
    if (pos.kind !== 'directive') {
      throw new Error(
        'stator: directive must be in attribute-name position (between tag name and `>`, not inside an attribute value)',
      )
    }
    invokeDirective(builder, value, pos.elementId)
    return
  }

  if (typeof value === 'object' && value !== null && OWN_CONTENT in value) {
    if (pos.kind !== 'directive') {
      throw new Error('stator: read:text and read:html go on an element')
    }
    handleOwnContent(builder, state, (value as OwnContent).read)
    return
  }

  if (isHtmlFragment(value)) {
    if (pos.kind !== 'text') {
      throw new Error('stator: cannot inline an html`...` fragment outside text position')
    }
    builder.pushRaw(value.html)
    return
  }

  // Arrays splice recursively: `{items.map((i) => <li>…</li>)}` is the
  // static-list idiom (each() remains the REACTIVE list primitive). Mixed
  // arrays are fine — fragments splice, scalars escape.
  if (Array.isArray(value) && pos.kind === 'text') {
    for (const item of value) processValue(builder, state, item)
    return
  }

  if (isEachResult(value)) {
    if (pos.kind !== 'text') {
      throw new Error('stator: cannot inline an each() result outside text position')
    }
    builder.pushRaw(value.html)
    return
  }

  if (isBranchResult(value)) {
    if (pos.kind !== 'text') {
      throw new Error('stator: cannot inline a when()/match() result outside text position')
    }
    builder.pushRaw(value.html)
    return
  }

  if (isDeferResult(value)) {
    if (pos.kind !== 'text') {
      throw new Error('stator: cannot inline a defer() result outside text position')
    }
    builder.pushRaw(value.html)
    return
  }

  if (isReadResult(value)) {
    handleRead(builder, state, value, pos)
    return
  }

  // read(item, …) → itemBind: register the per-row binding by position (text span
  // or attribute), the item analog of handleRead.
  if (isItemReadResult(value)) {
    handleItemRead(builder, state, value, pos)
    return
  }

  if (pos.kind === 'text') {
    builder.pushRaw(escapeText(textValue(value)))
    return
  }
  if (pos.kind === 'attr-value') {
    // The shared attr contract (wire/attr-value.ts): null → attribute ABSENT.
    const av = attrValue(value)
    if (av === null) builder.omitCurrentAttribute()
    else pushAttr(builder, sanitizeAttr(pos.attrName, av))
    return
  }
  throw new Error(`stator: cannot interpolate a plain value at ${pos.kind} position`)
}

function pushAttr(builder: HtmlBuilder, value: string): void {
  builder.pushAttrValue(value, escapeAttribute(value))
}

function invokeDirective(builder: HtmlBuilder, inv: DirectiveInvocation, elementId: string): void {
  const ctx: DirectiveContext<unknown> = {
    elementId,
    modifier: inv.modifier,
    arg: inv.arg,
    addAttribute: (name, value) => {
      builder.addAttribute(name, value)
    },
    registerCleanup: () => {
      // POC: no server-side cleanup
    },
  }
  inv.directive.apply(ctx)
}

/** A read that is its element's whole content. Text is patched on the element
 *  itself, which carries the slot, so there is no element around the value.
 *  Markup is a region inside the element, as it is in text position. */
function handleOwnContent(builder: HtmlBuilder, state: RenderState, r: unknown): void {
  if (!isReadResult(r)) {
    throw new Error('stator: read:text and read:html take a read')
  }
  const binding = {
    slotId: r.slotId,
    machineName: r.machineName,
    dependsOn: r.dependsOn,
    selector: r.selector,
    kind: 'text' as const,
  }
  if (isHtmlFragment(r.value)) {
    registerBinding(state, { ...binding, lastValue: r.value.html, markup: true })
    builder.setContent(`<!--s:${r.slotId}-->${r.value.html}<!--/s:${r.slotId}-->`)
    return
  }
  registerBinding(state, { ...binding, lastValue: r.value })
  builder.addAttribute('data-slot', r.slotId)
  builder.setContent(escapeText(textValue(r.value)))
}

function handleRead(
  builder: HtmlBuilder,
  state: RenderState,
  r: ReadResult,
  pos: ValuePosition,
): void {
  if (pos.kind === 'text' && isHtmlFragment(r.value)) {
    // Markup has no element of its own to live in. Comment markers bound the
    // region, as for a `when` arm, and a change replaces what is between them.
    registerBinding(state, {
      slotId: r.slotId,
      machineName: r.machineName,
      dependsOn: r.dependsOn,
      selector: r.selector,
      lastValue: r.value.html,
      kind: 'text',
      markup: true,
    })
    builder.pushRaw(`<!--s:${r.slotId}-->${r.value.html}<!--/s:${r.slotId}-->`)
    return
  }
  if (pos.kind === 'text') {
    registerBinding(state, {
      slotId: r.slotId,
      machineName: r.machineName,
      dependsOn: r.dependsOn,
      selector: r.selector,
      lastValue: r.value,
      kind: 'text',
    })
    builder.pushRaw(
      `<span data-slot="${escapeAttribute(r.slotId)}">${escapeText(textValue(r.value))}</span>`,
    )
    return
  }
  if (pos.kind === 'attr-value') {
    if (pos.hasLiteralText) {
      throw new Error(
        `stator: attribute "${pos.attrName}" mixes literal text with a read(). ` +
          `An attribute value must come from a single source — either the entire value ` +
          `inside one read() / selector, or a directive like class:list / style:list ` +
          `that owns the whole attribute.`,
      )
    }
    registerBinding(state, {
      slotId: r.slotId,
      machineName: r.machineName,
      dependsOn: r.dependsOn,
      selector: r.selector,
      lastValue: r.value,
      kind: 'attr',
      attrName: pos.attrName,
      parentId: pos.elementId,
    })
    // The shared attr contract (wire/attr-value.ts) — the same function the
    // patch side (recompute) normalizes with, so render and diff can't drift.
    {
      const av = attrValue(r.value)
      if (av === null) builder.omitCurrentAttribute()
      else pushAttr(builder, sanitizeAttr(pos.attrName, av))
    }
    return
  }
  throw new Error(`stator: read() result cannot be interpolated at ${pos.kind} position`)
}

/** Register a `read(item, …)` per-row binding by position — the item analog of
 *  handleRead. Pushes onto the row's binding list (owned by the ListBinding), not
 *  state.bindings; recompute diffs it per row and emits text- or attr-op patches. */
function handleItemRead(
  builder: HtmlBuilder,
  state: RenderState,
  r: ItemReadResult,
  pos: ValuePosition,
): void {
  const row = state.currentRowBindings
  if (!row) {
    throw new Error(
      'stator: read(item, …) interpolated outside an each() row render — an item binding ' +
        'is owned by its row (see the itemBind ownership rule). Use a machine read here.',
    )
  }
  if (pos.kind === 'text') {
    const slotId = allocSlotId(state)
    row.push({ kind: 'text', slotId, selector: r.selector, lastValue: r.value })
    builder.pushRaw(`<span data-slot="${slotId}">${escapeText(textValue(r.value))}</span>`)
    return
  }
  if (pos.kind === 'attr-value') {
    if (pos.hasLiteralText) {
      throw new Error(
        `stator: attribute "${pos.attrName}" mixes literal text with a read(item, …). ` +
          `An attribute value must come from a single source.`,
      )
    }
    row.push({
      kind: 'attr',
      attrName: pos.attrName,
      parentId: pos.elementId,
      selector: r.selector,
      lastValue: r.value,
    })
    // Same shared attr contract as every other attr writer.
    {
      const av = attrValue(r.value)
      if (av === null) builder.omitCurrentAttribute()
      else pushAttr(builder, sanitizeAttr(pos.attrName, av))
    }
    return
  }
  throw new Error(`stator: read(item, …) cannot be interpolated at ${pos.kind} position`)
}

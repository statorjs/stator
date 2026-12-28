import { registerBinding, requireCurrentRenderState } from '../../server/render-context.ts'
import { isUrlAttribute, safeAttrUrl } from '../../wire/safe-url.ts'
import { isReadResult } from '../read.ts'
import { type DirectiveInvocation, defineDirective, invoke, isDirectiveInvocation } from './core.ts'

/**
 * `{...spread}` on an element — forward a bag of attributes onto it. This is what
 * makes the `HTMLAttributes<Tag>` component pattern practical: a `<Button>` can
 * `<button {...rest} />` instead of hand-forwarding every native attribute.
 *
 * A spread value may be a literal OR a live machine `read(...)` — each read
 * registers the same attribute binding the normal `attr={read(...)}` path does,
 * so it patches on machine events (there is no separate reactive-spread wire).
 * A directive invocation (a `classList()` / `on()` result) is refused: a
 * directive owns a whole attribute and is not a plain value.
 *
 * Boolean/url semantics match the literal attr path (see html.ts handleRead):
 * false / null / undefined ⇒ the attribute is ABSENT, true ⇒ present-and-empty,
 * anything else stringifies; url-bearing names (href/src/…) get the scheme guard.
 */
export type SpreadAttrs = Record<string, unknown>

const ATTRIBUTE_NAME = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/
/** Names a spread refuses: `srcdoc`, and the attributes the runtime reads. */
const REFUSED = /^(?:srcdoc|data-slot|data-ref|data-stator-.*|data-event-.*)$/i

const spreadDirective = defineDirective<SpreadAttrs>({
  name: 'spread',
  apply({ elementId, arg, addAttribute }) {
    if (arg == null) return
    const state = requireCurrentRenderState()
    for (const [name, value] of Object.entries(arg)) {
      // A spread bag can be data (a query string, stored JSON), so its keys
      // are checked: only valid attribute names, and never an event handler.
      if (!ATTRIBUTE_NAME.test(name) || /^on/i.test(name)) continue
      if (REFUSED.test(name)) {
        throw new Error(
          `stator: {...spread} was given "${name}", which a spread does not carry. ` +
            (name.toLowerCase() === 'srcdoc'
              ? 'srcdoc is a whole document as markup, which escaping an attribute does not ' +
                'make safe. Set it on the element itself, from a value the app trusts.'
              : 'It is one of the attributes the page runtime reads, so a caller could ' +
                'address or send for an element that is not its own. Stator sets it.'),
        )
      }
      if (isDirectiveInvocation(value)) {
        throw new Error(
          `stator: a directive (class:list / style:list / on:) can't be a {...spread} value ` +
            `(attribute "${name}") — a directive owns a whole attribute. Apply it on the element directly.`,
        )
      }
      if (isReadResult(value)) {
        // A live machine read: register the same attr binding the normal
        // `attr={read(...)}` path registers, keyed to this element + name, so a
        // machine event patches it. No new wire — same shape recompute expects.
        registerBinding(state, {
          slotId: value.slotId,
          machineName: value.machineName,
          selector: value.selector,
          lastValue: value.value,
          kind: 'attr',
          attrName: name,
          parentId: elementId,
        })
        emitAttribute(name, value.value, addAttribute)
        continue
      }
      emitAttribute(name, value, addAttribute)
    }
  },
})

/** Emit one attribute with the shared boolean/url semantics. false/null/undefined
 *  ⇒ absent (no `addAttribute` call at all); true ⇒ present-and-empty; otherwise
 *  stringified, url-guarded on url-bearing names. `addAttribute` HTML-escapes. */
function emitAttribute(
  name: string,
  value: unknown,
  addAttribute: (name: string, value: string) => void,
): void {
  if (value === false || value === null || value === undefined) return
  if (value === true) {
    addAttribute(name, '')
    return
  }
  const str = typeof value === 'string' ? value : String(value)
  addAttribute(name, isUrlAttribute(name) ? safeAttrUrl(str) : str)
}

/** Wrap an attribute bag as the directive the compiler emits for `{...spread}`. */
export function spreadAttrs(attrs: SpreadAttrs): DirectiveInvocation<SpreadAttrs> {
  return invoke(spreadDirective, '', attrs)
}

import {
  allocSlotId,
  type ErasedSelector,
  keyToken,
  makeScope,
  popListScope,
  type RenderState,
  registerBinding,
  requireCurrentRenderState,
  type SlotId,
  unregisterBindingsForScope,
} from '../server/render-context.ts'
import { BRANCH_RESULT, hasBrand } from './brand.ts'
import { isReadResult, type ReadResult } from './read.ts'
import { type HtmlFragment, isHtmlFragment } from './types.ts'

/**
 * A conditional fragment. Same wire shape as EachResult — a position-marker
 * span whose innerHTML is swapped on key change. When inactive, the span has
 * no inner content, so the conditional body's DOM is genuinely absent (not
 * hidden via CSS).
 */
export interface BranchResult {
  readonly [BRANCH_RESULT]: true
  readonly html: string
  readonly slotId: SlotId
}

export function isBranchResult(v: unknown): v is BranchResult {
  return hasBrand(v, BRANCH_RESULT)
}

/**
 * Render the body for a branch result: clears any
 * existing descendant bindings under this slot, pushes a child scope, and
 * runs the renderer. Returns the inner HTML (empty when renderer is null).
 *
 * Descendant slot ids are scoped by the ARM (`s2:btrue:s0`,
 * `s2:bconfirmed:s0`) — the branch analogue of keyed rows' key scoping. Two
 * arms of one branch never share slot ids, so a patch computed for one arm
 * can never land inside the other's DOM (the stale-page hazard: a non-live
 * page showing arm A while the server diffs arm B must skip, not miswrite).
 */
export function renderBranchBody(
  state: RenderState,
  slotId: SlotId,
  armKey: unknown,
  renderer: (() => HtmlFragment) | null,
  /** Whether a machine drives the branch, so the arm is rendered again when
   *  it changes. */
  live: boolean,
): string {
  unregisterBindingsForScope(state, slotId)
  if (!renderer) return ''
  state.scopeStack.push(makeScope(`${slotId}:b${keyToken(String(armKey))}`))
  if (live) state.liveDepth += 1
  try {
    const fragment = renderer()
    if (!isHtmlFragment(fragment)) {
      throw new Error('stator: when()/match() renderer must return an html`...` result')
    }
    return fragment.html
  } finally {
    if (live) state.liveDepth -= 1
    popListScope(state)
  }
}

/**
 * Render `fn()` when `cond` is truthy; otherwise render nothing. Re-renders
 * only when the truthiness of `cond` flips — toggling between two truthy
 * values does not cause a swap.
 */
export function when<T>(cond: T | ReadResult<T>, fn: () => HtmlFragment): BranchResult {
  const state = requireCurrentRenderState()

  let value: T
  let slotId: SlotId
  let machineName: string | null = null
  let selector: ErasedSelector | null = null

  if (isReadResult(cond)) {
    value = cond.value as T
    slotId = cond.slotId
    machineName = cond.machineName
    selector = cond.selector
  } else {
    value = cond
    slotId = allocSlotId(state)
  }

  const keyFn = (v: unknown): boolean => !!v
  const renderFn = (v: unknown): (() => HtmlFragment) | null => (v ? fn : null)

  const activeKey = keyFn(value)
  const innerHtml = renderBranchBody(
    state,
    slotId,
    activeKey,
    renderFn(value),
    machineName !== null,
  )

  if (machineName && selector) {
    registerBinding(state, {
      slotId,
      machineName,
      dependsOn: isReadResult(cond) ? cond.dependsOn : undefined,
      selector,
      lastValue: value,
      kind: 'branch',
      branchKeyFn: keyFn,
      branchRenderFn: renderFn,
      lastBranchKey: activeKey,
    })
  }

  // Comment markers delimit the region (no injected node, valid in restricted
  // parents) — see each.ts for the rationale.
  const html = `<!--s:${slotId}-->${innerHtml}<!--/s:${slotId}-->`
  return { [BRANCH_RESULT]: true, html, slotId }
}

/**
 * Render the body for the matching case key, or nothing if no case matches.
 * Re-renders only when the key changes — toggling other context fields
 * doesn't cause a swap.
 *
 * Type-safe when `key` is a `ReadResult<TKey extends string>`: cases must be
 * keyed by the same literal union.
 */
export function match<TKey extends string>(
  key: TKey | ReadResult<TKey>,
  cases: Partial<Record<TKey, () => HtmlFragment>>,
): BranchResult {
  const state = requireCurrentRenderState()

  let value: TKey
  let slotId: SlotId
  let machineName: string | null = null
  let selector: ErasedSelector | null = null

  if (isReadResult(key)) {
    value = key.value as TKey
    slotId = key.slotId
    machineName = key.machineName
    selector = key.selector
  } else {
    value = key
    slotId = allocSlotId(state)
  }

  const keyFn = (v: unknown): unknown => v
  const renderFn = (v: unknown): (() => HtmlFragment) | null => {
    // Own arms only: a value like "constructor" or "__proto__" (it can come
    // from data) must find no arm, not an Object.prototype member.
    const k = String(v)
    if (!Object.hasOwn(cases, k)) return null
    const fn = (cases as Record<string, (() => HtmlFragment) | undefined>)[k]
    return fn ?? null
  }

  const innerHtml = renderBranchBody(
    state,
    slotId,
    keyFn(value),
    renderFn(value),
    machineName !== null,
  )

  if (machineName && selector) {
    registerBinding(state, {
      slotId,
      machineName,
      dependsOn: isReadResult(key) ? key.dependsOn : undefined,
      selector,
      lastValue: value,
      kind: 'branch',
      branchKeyFn: keyFn,
      branchRenderFn: renderFn,
      lastBranchKey: keyFn(value),
    })
  }

  // Comment markers delimit the region (no injected node, valid in restricted
  // parents) — see each.ts for the rationale.
  const html = `<!--s:${slotId}-->${innerHtml}<!--/s:${slotId}-->`
  return { [BRANCH_RESULT]: true, html, slotId }
}

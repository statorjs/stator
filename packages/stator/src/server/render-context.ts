import type { Collection } from '../collection/collection.ts'
import type { Resource } from '../template/resource.ts'
import type { HtmlFragment } from '../template/types.ts'

export type SlotId = string
export type MachineName = string
export type SessionId = string
export type ElementId = string

export type BindingKind = Binding['kind']

/** A binding-stored selector with its instance type erased. `any` (not
 *  `unknown`) is deliberate: parameters are contravariant, so a concrete
 *  `(instance: CartProxy) => T` is only assignable into an `any`-typed slot. */
// biome-ignore lint/suspicious/noExplicitAny: contravariant parameter — see doc comment
export type ErasedSelector = (instance: any) => unknown

/** A list binding's per-item renderer, item type erased (same variance argument). */
// biome-ignore lint/suspicious/noExplicitAny: contravariant parameter — see doc comment
export type ErasedItemRenderer = (item: any, index: number) => HtmlFragment

interface BindingBase {
  slotId: SlotId
  machineName: MachineName
  /** Every machine name and collection source id the binding is indexed
   *  under, when it reads more than one. Its selector then resolves all of its
   *  sources itself and ignores the argument it is given. Absent on a binding
   *  with the one source named by `machineName`. */
  dependsOn?: readonly string[] | undefined
  selector: ErasedSelector
  lastValue: unknown
}

export interface TextBinding extends BindingBase {
  kind: 'text'
  /** The read gives markup (`raw(…)` or a fragment), so its place in the page
   *  is a region whose content is replaced, and `lastValue` is that markup's
   *  text. Settled at the first render by what the selector returned. */
  markup?: true
}

export interface AttrBinding extends BindingBase {
  kind: 'attr'
  attrName: string
  parentId: ElementId
}

/** A keyed list's key selector, item type erased (same variance argument as
 *  ErasedSelector). */
// biome-ignore lint/suspicious/noExplicitAny: contravariant parameter — see ErasedSelector
export type ErasedKeyFn = (item: any) => unknown

export interface KeyedListBinding extends BindingBase {
  kind: 'list-keyed'
  /** Re-invoked per item for inserts and initial render. */
  itemRenderer: ErasedItemRenderer
  /** Derives each item's identity key (validated to string | number). */
  keyFn: ErasedKeyFn
  /** The previous render's keys, in order — the diff baseline. */
  lastKeys: string[]
  /** The rows of a list whose callback is given entries, by key. Absent on a
   *  list of a collection's own entries, which read their collection. */
  rowRefs?: Map<string, RowRef>
}

export interface BranchBinding extends BindingBase {
  kind: 'branch'
  /** The selector value reduced to a stable key — re-render only fires when
   *  the key changes (so `when` doesn't re-render on every truthy-to-truthy
   *  value transition). */
  branchKeyFn: (value: unknown) => unknown
  /** Returns the renderer for a given selector value, or null when nothing
   *  should be rendered. */
  branchRenderFn: (value: unknown) => (() => HtmlFragment) | null
  /** The last computed key — distinct from lastValue, which holds the raw
   *  selector result. */
  lastBranchKey: unknown
}

/** Discriminated on `kind`, so per-kind fields are required where they apply —
 *  recompute narrows on the discriminant instead of asserting optionals. */
export type Binding = TextBinding | AttrBinding | KeyedListBinding | BranchBinding

/**
 * A `defer` slot recorded during the sync render pass, resolved and filled in
 * the async resolve phase (see server/render.ts). Deliberately NOT a `Binding`
 * — it never enters `byMachine`, so `recompute` provably never revisits it: the
 * slot is static/one-shot, which is what keeps `defer` I/O off the session lock.
 */
export interface DeferRecord {
  slotId: SlotId
  resource: Resource
  /** Rendered with the resolved value when the resource fulfills. */
  ready: (value: unknown) => HtmlFragment
  /** Rendered with the reason when the resource rejects; absent ⇒ the rejection
   *  bubbles to route-level error handling. */
  error?: (reason: unknown) => HtmlFragment
}

interface Scope {
  prefix: string
  counter: number
  /** Per-scope element-id counter. Element ids are scoped by the arm/list they
   *  render in — exactly like slot ids — so a node inside a `match`/`when`/`each`
   *  keeps a STABLE id across a re-render. (A flat global counter shifted the id
   *  whenever the element-id'd sibling set changed, so the live wire patched the
   *  wrong node — FINDINGS #2.) */
  elementCounter: number
}

/** A fresh child scope: slot and element counters both start at 0, so ids inside
 *  are deterministic from the scope prefix regardless of surrounding renders. */
export function makeScope(prefix: string): Scope {
  return { prefix, counter: 0, elementCounter: 0 }
}

/** One row of a keyed list a machine holds, as its reads see it. The list
 *  keeps `item` current, and runs the row's reads again when it changes. */
export interface RowRef {
  /** The id the row's reads are indexed under. */
  readonly id: string
  item: unknown
}

/** The id a row's reads are indexed under, from its list's slot and its key
 *  token. It holds a NUL, as a collection source's id does. */
export function rowId(listSlotId: SlotId, token: string): string {
  return `\0row\0${keyedScopePrefix(listSlotId, token)}`
}

/** What a binding that is not on a machine depends on: one key of a
 *  collection, the collection as a whole (its membership, order and status)
 *  when there is no key, or one row of a keyed list. */
export type SourceRef = { collection: Collection<unknown>; key?: string } | { row: RowRef }

/** The id a source is indexed under. It holds a NUL, which no machine name
 *  does, so it never meets one in `byMachine`. */
export function sourceId(ref: SourceRef): string {
  if ('row' in ref) return ref.row.id
  return ref.key === undefined ? `\0${ref.collection.name}` : `\0${ref.collection.name}\0${ref.key}`
}

/** What a selector bound to a source is given: the value under the key (or
 *  `undefined` when the key is not there), the collection itself, or the
 *  row's item. */
export function sourceValue(ref: SourceRef): unknown {
  if ('row' in ref) return ref.row.item
  return ref.key === undefined ? ref.collection : ref.collection.get(ref.key)
}

export interface RenderState {
  images?: import('./images.ts').ImagesRenderInfo
  sessionId: SessionId
  routeKey: string
  bindings: Map<SlotId, Binding>
  /** Slot ids by what they depend on: a machine's name, or a collection
   *  source's id (`sourceId`). A binding's `machineName` holds either. */
  byMachine: Map<MachineName, Set<SlotId>>
  /** The collection sources this page reads, by id. */
  sources: Map<string, SourceRef>
  scopeStack: Scope[]
  /** `defer` slots recorded during the sync pass, drained by the resolve phase. */
  deferred: DeferRecord[]
  /** >0 while rendering inside a `defer` arm — machine bindings are illegal there
   *  (a defer slot is never re-diffed), so `registerBinding` throws. */
  deferDepth: number
  /** >0 while rendering a part of the page that is rendered again later: an
   *  arm a machine drives, or a row of a live list. A `defer` there would be
   *  filled once and come back empty, so `defer` throws. */
  liveDepth: number
  /** Whether this render should resolve `defer` slots. True on the read paths
   *  (GET, SSE-connect — off-lock); false for the `/__events` re-diff baseline,
   *  which runs UNDER the session lock and must never kick a defer thunk. */
  resolveDeferred: boolean
  /** Set only during a recompute-driven re-render (fan-out): nested `read()`s
   *  resolve their proxy from THIS runtime by machine name, instead of the
   *  closure-captured instance — which fan-out `rehydrate()` froze at
   *  connect-time, so an arm/list interior would otherwise render stale on the
   *  first data arrival (FINDINGS #3). Null on the initial render, where the
   *  closure instance already IS the current proxy. */
  currentRuntime: { proxyFor(name: string): unknown } | null
  /** The ids of the instances this render reached and may read. An event
   *  from the page for an instance of a machine with a key is taken only
   *  for one of these. */
  reached: Set<string>
}

export function createRenderState(sessionId: SessionId, routeKey: string): RenderState {
  return {
    sessionId,
    routeKey,
    bindings: new Map(),
    byMachine: new Map(),
    sources: new Map(),
    scopeStack: [makeScope('')],
    deferred: [],
    deferDepth: 0,
    liveDepth: 0,
    resolveDeferred: true,
    currentRuntime: null,
    reached: new Set(),
  }
}

let currentRenderState: RenderState | null = null

/** The images config as the render side sees it (set by renderRoute from
 *  HttpConfig). Components read it so their srcset widths and crop aspects
 *  can't drift from what the endpoint accepts; null outside a configured
 *  render (tests, apps without `images`). */
export function currentImages(): import('./images.ts').ImagesRenderInfo | null {
  return currentRenderState?.images ?? null
}

export function getCurrentRenderState(): RenderState | null {
  return currentRenderState
}

export function requireCurrentRenderState(): RenderState {
  if (!currentRenderState) {
    throw new Error('stator: must be called during a template render (inside runInRender)')
  }
  return currentRenderState
}

export function runInRender<T>(state: RenderState, fn: () => T): T {
  const prev = currentRenderState
  currentRenderState = state
  try {
    return fn()
  } finally {
    currentRenderState = prev
  }
}

function topScope(state: RenderState): Scope {
  const s = state.scopeStack[state.scopeStack.length - 1]
  if (!s) throw new Error('stator: render scope stack is empty')
  return s
}

export function allocSlotId(state: RenderState): SlotId {
  const scope = topScope(state)
  const id = `${scope.prefix ? `${scope.prefix}:` : ''}s${scope.counter++}`
  return id
}

export function allocElementId(state: RenderState): ElementId {
  const scope = topScope(state)
  return `${scope.prefix ? `${scope.prefix}:` : ''}e${scope.elementCounter++}`
}

export function pushListScope(state: RenderState, listSlotId: SlotId, iterIndex: number): void {
  state.scopeStack.push(makeScope(`${listSlotId}:i${iterIndex}`))
}

/**
 * Keyed-list scope: descendant slot ids are derived from the item's *key*, not
 * its position — so a row's inner slot ids survive reordering, and a patch can
 * address "the row for p1, wherever it is now". This is the item-identity
 * primitive keyed `each` is built on.
 */
export function pushKeyedScope(state: RenderState, listSlotId: SlotId, token: string): void {
  state.scopeStack.push(makeScope(`${listSlotId}:k${token}`))
}

/** Keyed scope prefix for a key token (shared by render and recompute). */
export function keyedScopePrefix(listSlotId: SlotId, token: string): string {
  return `${listSlotId}:k${token}`
}

/**
 * Encode an item key into a slot-id-safe token. Injective: only `[A-Za-z0-9-]`
 * pass through (NOT `_`, which is the escape character); everything else
 * becomes `_<codepoint hex>`. Keys land in `data-slot` attributes and CSS
 * attribute selectors, so the charset must be quote- and bracket-free.
 */
export function keyToken(key: string): string {
  return key.replace(/[^A-Za-z0-9-]/gu, (c) => `_${c.codePointAt(0)!.toString(16)}`)
}

export function popListScope(state: RenderState): void {
  if (state.scopeStack.length <= 1) {
    throw new Error('stator: cannot pop root render scope')
  }
  state.scopeStack.pop()
}

/**
 * Enter a `defer` arm's render scope (used by the resolve phase when it renders
 * the resolved arm). Scopes descendant slot ids under `${slotId}:d` — like a
 * branch arm — and raises `deferDepth` so machine reads inside the arm throw.
 */
export function pushDeferScope(state: RenderState, slotId: SlotId): void {
  state.scopeStack.push(makeScope(`${slotId}:d`))
  state.deferDepth += 1
}

export function popDeferScope(state: RenderState): void {
  if (state.scopeStack.length <= 1) {
    throw new Error('stator: cannot pop root render scope')
  }
  state.scopeStack.pop()
  state.deferDepth -= 1
}

export function registerBinding(state: RenderState, binding: Binding): void {
  // Runtime backstop for the defer/machine boundary (the static compile check is
  // the primary, build-time gate). A machine read — read(), or a machine-bound
  // each/when/match — inside a defer arm would need live re-diffing, but a defer
  // slot is one-shot and never revisited. Catch it (direct or reached through a
  // helper) rather than silently freeze the value.
  if (state.deferDepth > 0) {
    throw new Error(
      `stator: a machine read (read() / a machine-bound each/when/match) cannot appear inside a ` +
        `defer() arm — defer is one-shot and static, so the value would never update. For a live ` +
        `value, use a machine and place the read in a sibling slot outside the defer.`,
    )
  }
  state.bindings.set(binding.slotId, binding)
  for (const name of binding.dependsOn ?? [binding.machineName]) {
    let slotIds = state.byMachine.get(name)
    if (!slotIds) {
      slotIds = new Set()
      state.byMachine.set(name, slotIds)
    }
    slotIds.add(binding.slotId)
  }
}

/**
 * Remove every binding whose slot id is a *descendant* of the given scope prefix
 * (i.e. starts with `prefix:`). The prefix itself is not removed — useful when
 * re-rendering a list whose own list-binding must persist.
 */
export function unregisterBindingsForScope(state: RenderState, scopePrefix: string): void {
  const toRemove: SlotId[] = []
  for (const slotId of state.bindings.keys()) {
    if (slotId.startsWith(`${scopePrefix}:`)) {
      toRemove.push(slotId)
    }
  }
  for (const slotId of toRemove) {
    const b = state.bindings.get(slotId)!
    state.bindings.delete(slotId)
    for (const name of b.dependsOn ?? [b.machineName]) {
      const slotIds = state.byMachine.get(name)
      if (!slotIds) continue
      slotIds.delete(slotId)
      if (slotIds.size === 0) {
        state.byMachine.delete(name)
        state.sources.delete(name)
      }
    }
  }
}

export type EventDescriptor = {
  readonly __isEventDescriptor: true
  machine: string
  event: { type: string; [k: string]: unknown }
  /** Present when the descriptor came from `machine.submit(...)`: the page
   *  runtime reads the form's controls into the event when it is submitted.
   *  `event` then holds the type and the fields the page fixed at render. */
  form?: true
  /** `false` when the form asked to be left as it was typed once its event
   *  commits. Absent otherwise: a form is reset when its event commits. */
  reset?: false
}

export function createEventDescriptor(
  machine: string,
  event: { type: string; [k: string]: unknown },
  form?: true,
  opts?: { reset?: boolean },
): EventDescriptor {
  if (!form) return { __isEventDescriptor: true, machine, event }
  return opts?.reset === false
    ? { __isEventDescriptor: true, machine, event, form: true, reset: false }
    : { __isEventDescriptor: true, machine, event, form: true }
}

export function isEventDescriptor(v: unknown): v is EventDescriptor {
  return (
    typeof v === 'object' &&
    v !== null &&
    (v as Record<string, unknown>).__isEventDescriptor === true
  )
}

/** Called the first time a page binds a collection, so whoever delivers
 *  patches can start listening to it. Set by the SSE layer. The render path
 *  does not import that layer: it would be a cycle. */
let onCollectionBound: (collection: Collection<unknown>) => void = () => {}

export function setCollectionBoundHook(hook: (collection: Collection<unknown>) => void): void {
  onCollectionBound = hook
}

/** Record a collection source on this render and answer the id its bindings
 *  are indexed under. */
export function bindSource(state: RenderState, ref: SourceRef): string {
  const id = sourceId(ref)
  state.sources.set(id, ref)
  if ('collection' in ref) onCollectionBound(ref.collection)
  return id
}

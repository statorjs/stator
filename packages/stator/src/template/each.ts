import {
  type Collection,
  type Entry,
  entryOf,
  entryOfMember,
  isCollection,
  isEntry,
  isMember,
  type Member,
} from '../collection/collection.ts'
import {
  allocSlotId,
  type ErasedItemRenderer,
  type ErasedKeyFn,
  type ErasedSelector,
  type ItemBinding,
  keyedScopePrefix,
  keyToken,
  popListScope,
  pushKeyedScope,
  pushListScope,
  type RenderState,
  type RowRef,
  registerBinding,
  requireCurrentRenderState,
  rowId,
  type SlotId,
  unregisterBindingsForScope,
} from '../server/render-context.ts'
import { EACH_RESULT, hasBrand, ITEM_READ } from './brand.ts'
import { entriesOf, isReadResult, type ReadResult, read, readSource } from './read.ts'
import { type HtmlFragment, isHtmlFragment } from './types.ts'
import { VOID_ELEMENTS } from './void-elements.ts'

export interface EachOptions<T> {
  /** Item identity. When present, list changes emit per-item insert/remove/move
   *  patches instead of a full-body re-render — inner state (focus, transitions)
   *  survives reorders. Keys must be strings (numbers are coerced) and unique
   *  within the list. Without `key`, any list change re-renders the whole body. */
  key?: (item: T) => string | number
}

export interface EachResult {
  readonly [EACH_RESULT]: true
  readonly html: string
  readonly slotId: SlotId
}

export function isEachResult(v: unknown): v is EachResult {
  return hasBrand(v, EACH_RESULT)
}

/**
 * The value of an item-dependent interpolation inside an `each` row — what the
 * compiler lowers `read(item, …)` to. It
 * evaluates the selector against the *current* row's item now, and registers a
 * per-row binding so a later content change patches this one slot in place
 * (rather than re-rendering the row, so islands/focus survive).
 */
export interface ItemReadResult {
  readonly [ITEM_READ]: true
  readonly selector: (item: unknown, index: number) => unknown
  readonly value: unknown
}

export function isItemReadResult(v: unknown): v is ItemReadResult {
  return hasBrand(v, ITEM_READ)
}

export function itemBind(
  // biome-ignore lint/suspicious/noExplicitAny: erased item selector — the item type is the each callback's, recovered at the call site
  selector: (item: any, index: number) => unknown,
): ItemReadResult | ReadResult {
  const state = requireCurrentRenderState()
  // The row of an `each` over a collection is an entry: its fields are read
  // by key, like any entry read, and are not the row's to re-check.
  const item = state.currentItem
  if (isEntry(item)) {
    const index = state.currentItemIndex ?? 0
    return read(item, (value: unknown) => selector(value, index))
  }
  if (!state.currentRowBindings) {
    throw new Error(
      'stator: read(item, …) (itemBind) called outside an each() row render — an item ' +
        'binding is owned by its row, which supplies the item and re-diffs the binding. ' +
        'This happens when an item read sits inside a when()/match()/defer() arm (an arm ' +
        're-renders on its own schedule, without the row) or outside each() entirely. ' +
        'Use a machine read there instead.',
    )
  }
  // Compute the value now (for initial render); the per-row binding is registered
  // by html.ts, which knows the position (text span vs attribute) — same split as
  // read() → handleRead.
  const value = selector(state.currentItem, state.currentItemIndex ?? 0)
  return { [ITEM_READ]: true, selector, value }
}

/**
 * A row per member of a collection, in membership order. The row is an entry:
 * read its fields with `read(entry, selector)`. A member added, removed or
 * moved changes that row alone, and a change to a record re-runs the reads on
 * its entry and nothing else.
 */
export function each<V>(
  items: Collection<V>,
  fn: (entry: Entry<V>, index: number) => HtmlFragment,
): EachResult
/**
 * A row per member a selector over a collection returned, in the selector's
 * order: `each(read(places, (c) => c.members.sort(byName)), (place) => …)`. The
 * rows are entries, as for `each(collection, …)`, so a change to a record
 * re-runs the reads on its row alone. The selector is run again on any change
 * to the collection, to settle which rows there are and in what order.
 */
export function each<V>(
  items: ReadResult<readonly Member<V>[]>,
  fn: (entry: Entry<V>, index: number) => HtmlFragment,
): EachResult
/**
 * A row per item of a list a machine holds, by key:
 * `each(read(cart, (c) => c.lines), (line) => <Line line={line} />, { key: (l) => l.id })`.
 * The row is an entry. It has the key and nothing else, and its fields are
 * read with `read(line, selector)`, wherever the entry is passed. The list is
 * compared by key on each change to what it reads: a row that stays keeps its
 * DOM, and the reads of a row are run again when that row's item changed.
 */
export function each<T, K extends string | number = string>(
  items: ReadResult<readonly T[]>,
  fn: (row: Entry<T, K>, index: number) => HtmlFragment,
  opts: { key: (item: T) => K },
): EachResult
export function each<T>(
  items: readonly T[],
  fn: (item: T, index: number) => HtmlFragment,
  opts?: EachOptions<T>,
): EachResult
/** @deprecated A list read from a machine needs a `key`. */
export function each<T>(
  items: ReadResult<readonly T[]>,
  fn: (item: T, index: number) => HtmlFragment,
): EachResult
export function each<T>(
  source: readonly T[] | ReadResult<readonly T[]> | Collection<unknown>,
  fn: (item: T, index: number) => HtmlFragment,
  options?: EachOptions<T>,
): EachResult {
  const state = requireCurrentRenderState()
  let items = source as readonly T[] | ReadResult<readonly T[]>
  let opts = options
  let rowsAreEntries = false
  if (isCollection(source)) {
    // The list binds the collection as a whole, for membership and order. Each
    // row's fields bind their own key.
    items = readSource(state, { collection: source }, entriesOf) as ReadResult<readonly T[]>
    opts = { key: (entry) => (entry as Entry<unknown>).key }
    rowsAreEntries = true
  } else if (isReadResult(source) && !opts?.key && isWholeCollection(state, source)) {
    // A selector over a collection, with no `key`: its rows are members of the
    // collection, and each becomes that record's entry. The selector is
    // wrapped, so every later run is converted the same way.
    const inner = source.selector
    const toEntries: ErasedSelector = (collection) => memberEntries(inner(collection))
    items = {
      ...source,
      selector: toEntries,
      value: memberEntries(source.value),
    } as unknown as ReadResult<readonly T[]>
    opts = { key: (entry) => (entry as Entry<unknown>).key }
    rowsAreEntries = true
  }

  let array: T[]
  let slotId: SlotId
  let machineName: string | null = null
  let dependsOn: readonly string[] | undefined
  let selector: ErasedSelector | null = null

  if (isReadResult(items)) {
    array = items.value as T[]
    slotId = items.slotId
    machineName = items.machineName
    dependsOn = items.dependsOn
    selector = items.selector
  } else {
    array = [...items]
    slotId = allocSlotId(state)
  }

  const keyFn = opts?.key
  let innerHtml: string
  if (keyFn) {
    const keys = coerceKeys(array, keyFn as ErasedKeyFn, slotId)
    // A live list of the page's own items gives its callback an entry for
    // each row. The row's reads are bound to the row, and the list runs them
    // again when the row's item changes.
    let render = fn as ErasedItemRenderer
    let rowRefs: Map<string, RowRef> | undefined
    if (machineName && selector && !rowsAreEntries) {
      const refs = new Map<string, RowRef>()
      rowRefs = refs
      render = (item, index) => {
        const raw = (keyFn as ErasedKeyFn)(item) as string | number
        const key = String(raw)
        let ref = refs.get(key)
        if (!ref) {
          ref = { id: rowId(slotId, keyToken(key)), item }
          refs.set(key, ref)
        }
        ref.item = item
        const entry = entryOf(raw, ref)
        // A read the compiler bound to the row is a read of the entry too.
        state.currentItem = entry
        return (fn as ErasedItemRenderer)(entry, index)
      }
    }
    const body = renderKeyedListBody(state, slotId, array, keys, render)
    innerHtml = body.html
    if (machineName && selector) {
      registerBinding(state, {
        slotId,
        machineName,
        dependsOn,
        selector,
        lastValue: array,
        kind: 'list-keyed',
        itemRenderer: render,
        keyFn: keyFn as ErasedKeyFn,
        lastKeys: keys,
        rowsByKey: body.rowsByKey,
        rowRefs,
      })
    }
  } else {
    const body = renderListBody(state, slotId, array, fn)
    innerHtml = body.html
    if (machineName && selector) {
      registerBinding(state, {
        slotId,
        machineName,
        dependsOn,
        selector,
        lastValue: array,
        kind: 'list',
        itemRenderer: fn as ErasedItemRenderer,
        // Only opt into the granular path when there ARE item bindings —
        // otherwise (static-capture rows) leave it undefined so recompute
        // wholesale-re-renders as before, keeping content fresh.
        rows: body.rows.some((r) => r.length > 0) ? body.rows : undefined,
      })
    }
  }

  // Comment markers delimit the region instead of a wrapper element: they inject
  // no node into the user's DOM (no layout box, no CSS sibling/child selector
  // pollution) and are valid in restricted parents like <table>/<tbody> where a
  // <span> is foster-parented out. The client addresses the list by its markers.
  const html = `<!--s:${slotId}-->${innerHtml}<!--/s:${slotId}-->`
  return { [EACH_RESULT]: true, html, slotId }
}

/**
 * Render the body of a list (the contents inside the list span).
 * Used both during initial render and during recompute when a list re-renders.
 *
 * The caller is responsible for ensuring no child bindings exist for this scope
 * before calling — this function clears them and creates fresh ones.
 */
export function renderListBody<T>(
  state: RenderState,
  listSlotId: SlotId,
  items: readonly T[],
  fn: (item: T, index: number) => HtmlFragment,
): { html: string; rows: ItemBinding[][] } {
  unregisterBindingsForScope(state, listSlotId)

  // Save/restore the ambient row context around the whole body so a nested
  // each() (a row rendering its own list) doesn't clobber this list's row.
  const prevItem = state.currentItem
  const prevIndex = state.currentItemIndex
  const prevRow = state.currentRowBindings

  const chunks: string[] = []
  const rows: ItemBinding[][] = []
  for (let i = 0; i < items.length; i++) {
    pushListScope(state, listSlotId, i)
    const rowBindings: ItemBinding[] = []
    state.currentItem = items[i]
    state.currentItemIndex = i
    state.currentRowBindings = rowBindings
    try {
      const fragment = fn(items[i]!, i)
      if (!isHtmlFragment(fragment)) {
        throw new Error('stator: each() callback must return an html`...` result')
      }
      chunks.push(fragment.html)
      rows.push(rowBindings)
    } finally {
      popListScope(state)
    }
  }

  state.currentItem = prevItem
  state.currentItemIndex = prevIndex
  state.currentRowBindings = prevRow
  return { html: chunks.join(''), rows }
}

/**
 * Validate and coerce a keyed list's keys: strings pass, finite numbers are
 * coerced, anything else is an error. Duplicates are an error — two rows with
 * the same key is a data bug, not behavior to be polite about.
 */
/** Whether a read is of a collection as a whole, alone or among several
 *  sources, and not only of machines and single keys. */
function isWholeCollection(state: RenderState, r: ReadResult): boolean {
  return (r.dependsOn ?? [r.machineName]).some((id) => {
    const source = state.sources.get(id)
    return source !== undefined && 'collection' in source && source.key === undefined
  })
}

/** The entries of the members a selector returned. Anything else in the list
 *  has no record to read by key, so the list needs a `key` of its own. */
function memberEntries(list: unknown): Entry<unknown>[] {
  if (!Array.isArray(list)) {
    throw new Error(
      'stator: each() over a read of a collection needs a list. The selector returned ' +
        `${list === null ? 'null' : typeof list}.`,
    )
  }
  return list.map((item, i) => {
    if (!isMember(item)) {
      throw new Error(
        `stator: each() over a read of a collection got a row (${i}) that is not one of its ` +
          'members. Return members from the selector (c.members, filtered or sorted) to give ' +
          'rows that read their records, or pass { key } to render a list of your own objects.',
      )
    }
    return entryOfMember(item)
  })
}

export function coerceKeys(
  items: readonly unknown[],
  keyFn: ErasedKeyFn,
  listSlotId: SlotId,
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < items.length; i++) {
    const raw = keyFn(items[i])
    let key: string
    if (typeof raw === 'string') key = raw
    else if (typeof raw === 'number' && Number.isFinite(raw)) key = String(raw)
    else {
      throw new Error(
        `stator: each() key for item ${i} of list ${listSlotId} must be a string or finite ` +
          `number, got ${raw === null ? 'null' : typeof raw}`,
      )
    }
    if (seen.has(key)) {
      throw new Error(
        `stator: duplicate key "${key}" in keyed each() (list ${listSlotId}) — keys must be ` +
          `unique within a list`,
      )
    }
    seen.add(key)
    keys.push(key)
  }
  return keys
}

/** Initial render of a keyed list: items render under *key* scopes so their
 *  inner slot ids survive reordering. */
export function renderKeyedListBody<T>(
  state: RenderState,
  listSlotId: SlotId,
  items: readonly T[],
  keys: readonly string[],
  fn: (item: T, index: number) => HtmlFragment,
): { html: string; rowsByKey: Map<string, ItemBinding[]> } {
  unregisterBindingsForScope(state, listSlotId)
  const chunks: string[] = []
  const rowsByKey = new Map<string, ItemBinding[]>()
  for (let i = 0; i < items.length; i++) {
    const key = keys[i]!
    const row = renderKeyedItem(state, listSlotId, items[i] as T, i, key, fn)
    chunks.push(row.html)
    rowsByKey.set(key, row.bindings)
  }
  return { html: chunks.join(''), rowsByKey }
}

/**
 * Render one keyed item under its key scope. Used for initial render and for
 * `insert` patches during recompute. The rendered HTML must be a single root
 * element — index-addressed insert/remove/move ops count the list's element
 * children, so a multi-root item would corrupt every index after it.
 */
export function renderKeyedItem<T>(
  state: RenderState,
  listSlotId: SlotId,
  item: T,
  index: number,
  key: string,
  fn: (item: T, index: number) => HtmlFragment,
): { html: string; bindings: ItemBinding[] } {
  const token = keyToken(key)
  unregisterBindingsForScope(state, keyedScopePrefix(listSlotId, token))
  pushKeyedScope(state, listSlotId, token)

  // Item-value binding context for this row (keyed), save/restore
  // around the body so a nested each() doesn't clobber it.
  const prevItem = state.currentItem
  const prevIndex = state.currentItemIndex
  const prevRow = state.currentRowBindings
  const bindings: ItemBinding[] = []
  state.currentItem = item
  state.currentItemIndex = index
  state.currentRowBindings = bindings

  let html: string
  try {
    const fragment = fn(item, index)
    if (!isHtmlFragment(fragment)) {
      throw new Error('stator: each() callback must return an html`...` result')
    }
    html = fragment.html
  } finally {
    state.currentItem = prevItem
    state.currentItemIndex = prevIndex
    state.currentRowBindings = prevRow
    popListScope(state)
  }
  if (!isSingleRootElement(html)) {
    throw new Error(
      `stator: keyed each() item "${key}" must render exactly one root element — ` +
        `per-item patches address list children by index, so multi-root (or bare-text) ` +
        `items would corrupt sibling indices`,
    )
  }
  return { html: stampRowKey(html, token), bindings }
}

/**
 * Mark a row's root element with its key token. Keyed-list ops address rows by
 * index, and the client checks this marker against the key each op names, so
 * a page whose rows are not the ones the server diffed from is caught before
 * an op lands on the wrong row. `html` is a single root element, with nothing
 * but whitespace and comments around it.
 */
function stampRowKey(html: string, token: string): string {
  let i = 0
  while (true) {
    i = html.indexOf('<', i)
    if (!html.startsWith('<!--', i)) break
    i = html.indexOf('-->', i + 4) + 3
  }
  const name = /^<[a-zA-Z][\w-]*/.exec(html.slice(i))![0]
  const at = i + name.length
  return `${html.slice(0, at)} data-stator-key="${token}"${html.slice(at)}`
}

/**
 * True when `html` consists of exactly one root element (plus optional
 * surrounding whitespace). A small scanner, quote- and comment-aware — not a
 * full parser; it only tracks nesting depth at the top level.
 */
export function isSingleRootElement(html: string): boolean {
  let i = 0
  let roots = 0
  let depth = 0
  const n = html.length
  while (i < n) {
    const c = html[i]!
    if (c !== '<') {
      // Bare text at the top level (other than whitespace) is not an element.
      if (depth === 0 && !/\s/.test(c)) return false
      i++
      continue
    }
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4)
      if (end === -1) return false
      i = end + 3
      continue
    }
    const isClosing = html[i + 1] === '/'
    // Scan to the tag's real end, skipping quoted attribute values.
    let j = i + 1
    let quote: string | null = null
    while (j < n) {
      const ch = html[j]!
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      j++
    }
    if (j >= n) return false
    if (isClosing) {
      depth--
      if (depth < 0) return false
    } else {
      const nameMatch = html.slice(i + 1, j).match(/^([a-zA-Z][\w-]*)/)
      const tag = nameMatch ? nameMatch[1]!.toLowerCase() : ''
      const selfClosing = html[j - 1] === '/' || VOID_ELEMENTS.has(tag)
      if (depth === 0) {
        roots++
        if (roots > 1) return false
      }
      if (!selfClosing) depth++
    }
    i = j + 1
  }
  return roots === 1 && depth === 0
}

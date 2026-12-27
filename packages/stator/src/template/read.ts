import {
  type Collection,
  type CollectionView,
  type Entry,
  isCollection,
  isEntry,
  originOf,
  viewOf,
} from '../collection/collection.ts'
import type { AnyMachineDef } from '../server/define-machine.ts'
import { defForProxy } from '../server/instance-proxy.ts'
import {
  allocSlotId,
  bindSource,
  type ErasedSelector,
  type RowRef,
  requireCurrentRenderState,
  type SlotId,
  type SourceRef,
  sourceValue,
} from '../server/render-context.ts'
import { hasBrand, READ_RESULT } from './brand.ts'
import type { InstanceOf } from './types.ts'

export interface ReadResult<T = unknown> {
  readonly [READ_RESULT]: true
  slotId: SlotId
  machineName: string
  /** Every source's id, on a read of several sources. */
  dependsOn?: readonly string[] | undefined
  selector: ErasedSelector
  /** The machine proxy this read was bound against. Re-evaluating
   *  `selector(instance)` always returns fresh state because the proxy
   *  reads through `actor.getSnapshot()` on every access. */
  instance: unknown
  value: T
}

export function isReadResult(v: unknown): v is ReadResult {
  return hasBrand(v, READ_RESULT)
}

/** What a selector is given for one source of a read of several. */
export type SourceValue<TSource> =
  TSource extends ReadResult<infer T>
    ? T
    : TSource extends Entry<infer T>
      ? T
      : TSource extends Collection<infer V>
        ? CollectionView<V>
        : TSource

export function read<TDef extends AnyMachineDef, TResult>(
  instance: InstanceOf<TDef>,
  selector: (instance: InstanceOf<TDef>) => TResult,
): ReadResult<TResult>
/**
 * A read of a read: `read(colorway, (c) => plateStyle(c))`, where `colorway`
 * is a read a component was given as a prop. The selector is given the value
 * of that read, and the result is live on whatever that read is live on. It is
 * how a component computes from a value it was handed without knowing which
 * machine, row or record the value comes from.
 */
export function read<T, TResult>(
  source: ReadResult<T>,
  selector: (value: T) => TResult,
): ReadResult<TResult>
/**
 * One record: `read(forecasts.entry(id), (f) => f?.temp)` for a key of a
 * collection, or `read(row, (r) => r.name)` for a row of a keyed list. The
 * selector is given the record's value, and the read is run again when that
 * record changes and for no other change to its collection or list. It is
 * live wherever the entry has been passed, a component included.
 */
export function read<T, TResult>(
  entry: Entry<T>,
  selector: (value: T) => TResult,
): ReadResult<TResult>
/**
 * A collection as a whole: `read(places, (c) => c.ready)`, or
 * `read(places, (c) => c.members.filter(…).sort(…))` for a list. The selector
 * is given the collection's status and its members, and the read is run again
 * on any change to the collection. A list of members handed to `each` gives
 * rows that still read their own records by key.
 */
export function read<V, TResult>(
  collection: Collection<V>,
  selector: (view: CollectionView<V>) => TResult,
): ReadResult<TResult>
/**
 * Several sources in one read: `read([forecasts.entry(id), settings], (f, s) =>
 * windVM(f, s.units))`. Machines, entries and collections are taken together,
 * and the selector is given one argument per source, each as a read of that
 * source alone would give it. The read is run again when any of them changes.
 */
export function read<const TSources extends readonly unknown[], TResult>(
  sources: TSources,
  selector: (...values: { [K in keyof TSources]: SourceValue<TSources[K]> }) => TResult,
): ReadResult<TResult>
/**
 * Live field of an `each` row — `read(item, (i) => i.field)`. `read()` is the
 * one marker for live data, so an item field that changes over time is read the
 * same way a machine value is. The compiler lowers this form to a per-row
 * `itemBind`; it is valid only where `item` is the each callback's item param.
 */
export function read<TItem, TResult>(
  item: TItem,
  selector: (item: TItem) => TResult,
): ReadResult<TResult>
/**
 * Client-machine read with a fallback — `read(qty, (q) => q.count, 1)` in an
 * island template. The island's shell renders `fallback` (text, or the
 * attribute's value) until the island connects and the read takes over.
 */
export function read<TInstance extends { readonly __actor: unknown }, TResult>(
  instance: TInstance,
  selector: (instance: TInstance) => TResult,
  fallback: NoInfer<TResult>,
): ReadResult<TResult>
export function read(
  // biome-ignore lint/suspicious/noExplicitAny: overload implementation — the typed surface is the two signatures above
  instance: any,
  // biome-ignore lint/suspicious/noExplicitAny: overload implementation — see above
  selector: (instance: any) => unknown,
): ReadResult {
  const state = requireCurrentRenderState()
  if (Array.isArray(instance)) return readSeveral(state, instance, selector)
  if (isReadResult(instance)) return readOfRead(state, instance, selector)
  if (isEntry(instance)) return readSource(state, refOfEntry(instance), selector)
  if (isCollection(instance)) {
    return readSource(state, { collection: instance }, (c: Collection<unknown>) =>
      selector(viewOf(c)),
    )
  }
  const def = defForProxy(instance as unknown as object)
  if (!def) {
    // The row signature exists only for typing. The compiler rewrites a read
    // of an each() callback's row to itemBind, so any other value that gets
    // here was never a row the compiler could see.
    throw new Error(
      'stator: read() was given a value that is not a machine, an entry, a collection or a read. ' +
        'A row is read live only inside its own each(list, (row) => …) callback, and that ' +
        'does not carry into a component the row is passed to. `stator check` reports the line.',
    )
  }
  const slotId = allocSlotId(state)
  // During a recompute-driven re-render (fan-out), resolve the CURRENT proxy for
  // this machine so arm/list interiors see fresh state — the closure `instance`
  // was frozen at connect-time by `rehydrate()` (FINDINGS #3). On the initial
  // render `currentRuntime` is null and `instance` already IS the current proxy.
  const live = state.currentRuntime?.proxyFor(def.name)
  const source = live ?? instance
  const value = selector(source)
  return {
    [READ_RESULT]: true,
    slotId,
    machineName: def.name,
    selector: selector as ErasedSelector,
    instance: source,
    value,
  }
}

/** A read of another read's value. It is bound to what that read is bound to,
 *  and each run takes that read's selector first. */
function readOfRead(
  state: ReturnType<typeof requireCurrentRenderState>,
  inner: ReadResult,
  // biome-ignore lint/suspicious/noExplicitAny: erased — the value type is the inner read's
  selector: (value: any) => unknown,
): ReadResult {
  return {
    [READ_RESULT]: true,
    slotId: allocSlotId(state),
    machineName: inner.machineName,
    dependsOn: inner.dependsOn,
    selector: (source: unknown) => selector(inner.selector(source)),
    instance: inner.instance,
    value: selector(inner.value),
  }
}

/** What a read's selector is run on now: nothing for a read of several
 *  sources, which resolves its own, and else its one source's current value. */
function inputOf(state: ReturnType<typeof requireCurrentRenderState>, r: ReadResult): unknown {
  if (r.dependsOn) return undefined
  const source = state.sources.get(r.machineName)
  if (source) return sourceValue(source)
  return state.currentRuntime?.proxyFor(r.machineName) ?? r.instance
}

/** What an entry's reads are bound to: its key of its collection, or its row. */
function refOfEntry(entry: Entry<unknown>): SourceRef {
  const origin = originOf(entry)
  return isCollection(origin)
    ? { collection: origin, key: String(entry.key) }
    : { row: origin as RowRef }
}

/** A read bound to a collection source. Shared by `read(entry, …)` and by
 *  `each(collection, …)`, which binds the collection as a whole. */
export function readSource(
  state: ReturnType<typeof requireCurrentRenderState>,
  ref: SourceRef,
  // biome-ignore lint/suspicious/noExplicitAny: erased — the source's value type is the caller's
  selector: (value: any) => unknown,
): ReadResult {
  const id = bindSource(state, ref)
  return {
    [READ_RESULT]: true,
    slotId: allocSlotId(state),
    machineName: id,
    selector: selector as ErasedSelector,
    instance: 'row' in ref ? ref.row : ref.collection,
    value: selector(sourceValue(ref)),
  }
}

/** A read of several sources. The binding is indexed under every one of them,
 *  and its selector resolves them all at each run, so it is the same run
 *  whichever source changed. */
function readSeveral(
  state: ReturnType<typeof requireCurrentRenderState>,
  sources: readonly unknown[],
  // biome-ignore lint/suspicious/noExplicitAny: erased — one argument per source
  selector: (...values: any[]) => unknown,
): ReadResult {
  if (sources.length === 0) {
    throw new Error('stator: read([…]) needs at least one source')
  }
  const ids: string[] = []
  const values: Array<() => unknown> = []
  sources.forEach((source, i) => {
    if (isReadResult(source)) {
      ids.push(...(source.dependsOn ?? [source.machineName]))
      values.push(() => source.selector(inputOf(state, source)))
      return
    }
    if (isEntry(source)) {
      const ref = refOfEntry(source)
      ids.push(bindSource(state, ref))
      values.push(() => sourceValue(ref))
      return
    }
    if (isCollection(source)) {
      ids.push(bindSource(state, { collection: source }))
      values.push(() => viewOf(source))
      return
    }
    const def =
      typeof source === 'object' && source !== null ? defForProxy(source as object) : undefined
    if (!def) {
      throw new Error(
        `stator: read([…]) source ${i} is not a machine, a collection, an entry or a read`,
      )
    }
    ids.push(def.name)
    // The current proxy under a fan-out recompute, as for a read of one machine.
    values.push(() => state.currentRuntime?.proxyFor(def.name) ?? source)
  })
  const all = (): unknown => selector(...values.map((value) => value()))
  return {
    [READ_RESULT]: true,
    slotId: allocSlotId(state),
    machineName: ids[0]!,
    dependsOn: [...new Set(ids)],
    selector: all,
    instance: sources[0],
    value: all(),
  }
}

/** Every member of a collection as an entry, in membership order. */
export function entriesOf(collection: Collection<unknown>): Entry<unknown>[] {
  return collection.keys().map((key) => collection.entry(key))
}

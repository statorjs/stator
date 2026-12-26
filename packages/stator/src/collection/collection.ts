/**
 * A keyed collection: a named set of records that server code writes and that
 * the rest of an app reads. It is the home for state the app learns and does
 * not decide (a forecast, a row another system owns), where a machine is the
 * home for state the app decides.
 *
 * This module holds no server code, so a machine, a page and `boot.ts` can all
 * import it.
 */

/** What one flush announces. Every write since the last flush is in it once. */
export interface CollectionChange {
  /** Keys set since the last flush and present now, in the order first written. */
  readonly changed: readonly string[]
  /** Keys that were present at the last flush and are gone now. */
  readonly removed: readonly string[]
  /** True when `ready` or `stale` changed since the last flush. */
  readonly status: boolean
}

export type CollectionListener = (change: CollectionChange) => void

const ENTRY = Symbol.for('stator.collection.entry')

/**
 * A handle on one record: a key of a collection, or a row of a keyed list a
 * machine holds. It exposes the key and nothing else. The value is read
 * through `read(entry, selector)`, which is what lets the framework know the
 * read depends on this record, wherever the handle has been passed.
 *
 * `T` is what a selector is given. A handle from `collection.entry(key)` is an
 * `Entry<V | undefined>`, since the key may not be there. `K` is the key's
 * type: a string for a collection, and what the list's `key` returned for a
 * row.
 */
export interface Entry<T, K extends string | number = string> {
  readonly key: K
  /** @internal What the record belongs to: a collection, or a row of a list. */
  readonly [ENTRY]: object
  /** @internal Carries `T`. Never set. */
  readonly __value?: T
}

const MEMBER = Symbol.for('stator.collection.member')

/**
 * One record as a selector over the whole collection sees it: its key and its
 * value. A selector that returns members, filtered or in another order, gives
 * `each` rows that are those records' entries.
 */
export interface Member<V> {
  readonly key: string
  readonly value: V
  /** @internal The collection the member belongs to. */
  readonly [MEMBER]: Collection<unknown>
}

/** What a selector is given by `read(collection, selector)`. */
export interface CollectionView<V> {
  /** False until the first write or `markReady()`. Tells an empty collection
   *  from one that has not loaded. */
  readonly ready: boolean
  /** True while the writer has said its records may be out of date. */
  readonly stale: boolean
  /** Every record, in the order first set. */
  readonly members: readonly Member<V>[]
}

export function isMember(value: unknown): value is Member<unknown> {
  return typeof value === 'object' && value !== null && MEMBER in value
}

/** @internal The entry of the record a member stands for. */
export function entryOfMember(member: Member<unknown>): Entry<unknown> {
  return member[MEMBER].entry(member.key)
}

/** @internal The view a selector over the whole collection is given. `members`
 *  is built when it is first read: a selector that asks only whether the
 *  collection is ready walks nothing. */
export function viewOf<V>(collection: Collection<V>): CollectionView<V> {
  let members: Member<V>[] | undefined
  return {
    ready: collection.ready,
    stale: collection.stale,
    get members() {
      members ??= collection.keys().map((key) =>
        Object.freeze({
          key,
          value: collection.get(key) as V,
          [MEMBER]: collection as Collection<unknown>,
        }),
      )
      return members
    },
  }
}

export interface Collection<V, Name extends string = string> {
  /** The name a binding and a machine's `peers` know this collection by. */
  readonly name: Name
  /** The value under `key`, or `undefined` when the key is not there. */
  get(key: string): V | undefined
  has(key: string): boolean
  /** The keys, in the order they were first set. */
  keys(): string[]
  readonly size: number
  /** False until the first write or `markReady()`: nothing has been loaded
   *  yet, which is not the same as loaded and empty. */
  readonly ready: boolean
  /** True while the writer has said its records may be out of date. */
  readonly stale: boolean
  /** Write a record. Setting a key to the value it already holds is not a
   *  change and announces nothing. */
  set(key: string, value: V): void
  /** Remove a record. Answers whether the key was there. */
  delete(key: string): boolean
  /** Say the collection is loaded, for a source that turned out to be empty. */
  markReady(): void
  /** Say the records may be out of date (a lost connection), or with `false`
   *  that they are current again. The records stay as they are. */
  markStale(stale?: boolean): void
  /** A handle on one key, for `read`. */
  entry(key: string): Entry<V | undefined>
  /** Call `listener` once per flush with what changed. Returns a function
   *  that stops it. */
  subscribe(listener: CollectionListener): () => void
}

export function isEntry(value: unknown): value is Entry<unknown, string | number> {
  return typeof value === 'object' && value !== null && ENTRY in value
}

/** @internal The collection an entry belongs to. */
export function collectionOf(entry: Entry<unknown>): Collection<unknown> {
  return entry[ENTRY] as Collection<unknown>
}

/** @internal An entry that is not a collection's: `origin` says what it is a
 *  record of, and only whoever made it can read that back. */
export function entryOf<T, K extends string | number>(key: K, origin: object): Entry<T, K> {
  return Object.freeze({ key, [ENTRY]: origin })
}

/** @internal What an entry belongs to. */
export function originOf(entry: Entry<unknown, string | number>): object {
  return entry[ENTRY]
}

const COLLECTION = Symbol.for('stator.collection')

export function isCollection(value: unknown): value is Collection<unknown> {
  return typeof value === 'object' && value !== null && COLLECTION in value
}

/**
 * Process-wide state, kept on `globalThis` so it is one thing however many
 * times this module or an app's module is evaluated.
 */
interface Registry {
  byName: Map<string, Collection<unknown>>
  /** Set by the dev server. See `collection()`. */
  reuseByName: boolean
  report: (name: string, err: unknown) => void
}

const REGISTRY = Symbol.for('stator.collection.registry')

/** How many machine transitions are running now. The server counts them under
 *  this key. This module imports no server code, so it reads the count there. */
const TRANSITIONS = Symbol.for('stator.dispatch.depth')

function transitionDepth(): number {
  return (globalThis as { [TRANSITIONS]?: number })[TRANSITIONS] ?? 0
}

function registry(): Registry {
  const g = globalThis as { [REGISTRY]?: Registry }
  g[REGISTRY] ??= {
    byName: new Map(),
    reuseByName: false,
    report: (name, err) => console.error(`stator: a listener on collection "${name}" threw`, err),
  }
  return g[REGISTRY]
}

/**
 * @internal The dev server turns this on. An edit that reaches a collection's
 * module makes dev import that module again, and `boot.ts` is not run again,
 * so a second `collection()` call with a known name must answer the collection
 * `boot` is still writing to.
 */
export function reuseCollectionsByName(on: boolean): void {
  registry().reuseByName = on
}

/** @internal How a listener's error is reported. The server routes it to its log. */
export function reportCollectionErrorsWith(report: Registry['report']): void {
  registry().report = report
}

/** @internal Forget every collection. For tests, which define the same names again. */
export function resetCollections(): void {
  registry().byName.clear()
}

/**
 * Define a collection held in memory.
 *
 * ```ts
 * export const forecasts = collection<Forecast>({ name: 'forecasts' })
 *
 * forecasts.set('london', forecast) // from boot.ts, or from an effect
 * ```
 *
 * A name belongs to one collection. A second collection with a name already
 * taken is an error, except under `stator dev`, where it answers the first.
 */
export function collection<V, const Name extends string = string>(options: {
  name: Name
}): Collection<V, Name> {
  const { name } = options
  if (typeof name !== 'string' || name === '') {
    throw new Error('stator: collection() needs a name — collection({ name: "forecasts" }).')
  }
  const reg = registry()
  const existing = reg.byName.get(name)
  if (existing) {
    if (reg.reuseByName) return existing as Collection<V, Name>
    throw new Error(
      `stator: a collection named "${name}" already exists. A name belongs to one collection: ` +
        'export it from one module and import it where it is used.',
    )
  }

  const values = new Map<string, V>()
  const listeners = new Set<CollectionListener>()
  let ready = false
  let stale = false

  // What the next flush will announce. `touched` remembers, for each key
  // written since the last flush, whether it was present at that flush.
  const touched = new Map<string, boolean>()
  let statusChanged = false
  let scheduled = false

  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(flush)
  }

  const touch = (key: string): void => {
    if (!touched.has(key)) touched.set(key, values.has(key))
    schedule()
  }

  const flush = (): void => {
    scheduled = false
    const changed: string[] = []
    const removed: string[] = []
    for (const [key, wasPresent] of touched) {
      if (values.has(key)) changed.push(key)
      else if (wasPresent) removed.push(key)
    }
    const change: CollectionChange = { changed, removed, status: statusChanged }
    touched.clear()
    statusChanged = false
    // A key set and deleted between two flushes, having not been there before,
    // leaves nothing to say.
    if (changed.length === 0 && removed.length === 0 && !change.status) return
    for (const listener of [...listeners]) {
      try {
        listener(change)
      } catch (err) {
        reg.report(name, err)
      }
    }
  }

  // A guard, an action and a selector read. A write from one of them would
  // announce a change in the middle of the transition that caused it.
  const refuseDuringTransition = (): void => {
    if (transitionDepth() > 0) {
      throw new Error(
        `stator: collection "${name}" was written while a machine was handling an event. A ` +
          'guard, an action and a selector only read. Write from an effect, and let the machine ' +
          'react to the change through `subscribes`.',
      )
    }
  }

  const self: Collection<V, Name> = {
    name,
    get: (key) => values.get(key),
    has: (key) => values.has(key),
    keys: () => [...values.keys()],
    get size() {
      return values.size
    },
    get ready() {
      return ready
    },
    get stale() {
      return stale
    },
    set(key, value) {
      if (typeof key !== 'string') {
        throw new Error(`stator: collection "${name}" keys are strings — got ${typeof key}.`)
      }
      refuseDuringTransition()
      if (values.has(key) && Object.is(values.get(key), value)) return
      touch(key)
      values.set(key, value)
      if (!ready) {
        ready = true
        statusChanged = true
      }
    },
    delete(key) {
      refuseDuringTransition()
      if (!values.has(key)) return false
      touch(key)
      values.delete(key)
      return true
    },
    markReady() {
      refuseDuringTransition()
      if (ready) return
      ready = true
      statusChanged = true
      schedule()
    },
    markStale(next = true) {
      refuseDuringTransition()
      if (stale === next) return
      stale = next
      statusChanged = true
      schedule()
    },
    entry: (key) => Object.freeze({ key, [ENTRY]: self as Collection<unknown> }),
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  Object.defineProperty(self, COLLECTION, { value: true })
  reg.byName.set(name, self as Collection<unknown>)
  return self
}

import {
  type AnyActor,
  type AnyMachineDef,
  createActor,
  type EventOf,
  isStatorMachine,
  type MachineDef,
  type SendResult,
  type Snapshot,
} from '../engine/index.ts'

/** The helpers an island machine's selectors receive. Client machines have no
 *  peers; one proxy serves `peers` and its deprecated old name `reads`, as the
 *  server's helpers do, and throws on any access. */
const CLIENT_PEERS = new Proxy(
  {},
  {
    get(_t, prop: string) {
      throw new Error(
        `stator: client machines have no peers (accessed peers.${prop}, or its old name reads.${prop})`,
      )
    },
  },
)
const CLIENT_HELPERS = { peers: CLIENT_PEERS, reads: CLIENT_PEERS } as never

/** Event names sendable as a bare string: only members whose shape is
 *  satisfied by `{ type }` alone — an event with a required payload must be
 *  sent as an object. (For the loose ClientEvent this admits any string,
 *  preserving the untyped tier's behavior.) */
export type BareEventTypes<E extends { type: string }> = E extends { type: infer T extends string }
  ? { type: T } extends E
    ? T
    : never
  : never

/**
 * The client-side reactive handle for a machine. Returned by `use()`, held as a
 * class field (`qty = use(Qty)`). Exposes:
 *   - `state`, the current state's name, for a machine with real states.
 *   - each selector / context key as a live property (read through the actor's
 *     current snapshot on every access — the client mirror of the server
 *     instance proxy). This is what `bind:text={qty.count}` reads.
 *   - `send(event)` to drive transitions, typed to the machine's event union
 *     (declared `events:`, derived from `on` keys, or loose for data-only).
 *     It returns the engine's `SendResult`: `{ committed, refusal? }`.
 *   - the underlying actor (non-enumerable) for the binding loop to subscribe.
 */
export interface ClientInstanceBase<
  E extends { type: string } = { type: string; [k: string]: unknown },
> {
  /** Deliver an event to the machine. The result is the engine's: whether a
   *  transition fired and, when none did, the refusal a guard gave. */
  send(event: E | BareEventTypes<E>): SendResult
  /** @internal — the actor a binding subscribes to. */
  readonly __actor: AnyActor
}

type DeclaredKeys<T> = keyof { [K in keyof T as string extends K ? never : K]: T[K] }

/** Context keys + selector results as readonly live properties — the typed
 *  mirror of what the runtime proxy exposes. */
type ClientView<D> =
  D extends MachineDef<infer C, infer _E, infer S, infer Sel, infer _N>
    ? { readonly [K in keyof C]: C[K] } & {
        // A machine with no declared selectors has an index-signature selector
        // type; mapping it would make every property access legal.
        readonly [K in keyof Sel as string extends K ? never : K]: Sel[K] extends (
          ...args: never[]
        ) => infer R
          ? R
          : never
      } & ('state' extends keyof C | DeclaredKeys<Sel>
          ? unknown
          : {
              /** The current state's name. A context key or selector named
               *  `state` takes its place. */
              readonly state: S
            })
    : unknown

export type ClientInstance<D extends MachineDef = MachineDef> = ClientInstanceBase<EventOf<D>> &
  ClientView<D>

/** An actor plus an optional deferred seed thunk — evaluated at the element's
 *  connect (when attributes are available), not at construction. */
export interface CollectedActor {
  actor: AnyActor
  seedThunk?: () => Record<string, unknown>
}

/** Active collector: `use()` registers its actor here during element
 *  construction, so `StatorElement` can start/seed/stop them on connect/disconnect.
 *  A stack supports nested construction (rare, but correct).
 *
 *  Dual-bundle note: module state is PER BUNDLE, and
 *  the page runtime and island modules are separate bundles. This stack is
 *  safe because it is construction-scoped and both its writer (`use()`) and
 *  its reader (`StatorElement`) always come from the SAME bundle as the
 *  island class using them. State that must be PAGE-scoped (one value across
 *  all bundles) must live on `window` — see client-id.ts. */
const collectors: CollectedActor[][] = []

export function pushCollector(): CollectedActor[] {
  const bucket: CollectedActor[] = []
  collectors.push(bucket)
  return bucket
}

export function popCollector(): void {
  collectors.pop()
}

/**
 * Instantiate a client machine, owned by the constructing element. The optional
 * seed sets initial context (the narrow hydration seed). A plain object is
 * applied eagerly; a **thunk** `() => ({...})` is deferred to the element's
 * connect — required when the seed reads `this.attrs`, since attributes aren't
 * available at construction (the custom-element upgrade-timing rule).
 */
/** What `use()` says when it is handed the `{ name }` an island's bundle
 *  carries for a machine it only addresses, or something else entirely. */
function notAMachine(value: unknown): string {
  const stub = (value ?? {}) as { name?: unknown; __stub?: unknown }
  const what =
    typeof stub.name === 'string'
      ? `the "${stub.name}" identity stub${typeof stub.__stub === 'string' ? ` (${stub.__stub})` : ''}`
      : 'a value that is not a machine'
  return (
    `stator: use() was given ${what}, not a machine definition. An island's bundle carries a ` +
    "machine's code when its script passes the import to use(), as in `cart = use(Cart)`; an " +
    'import the script only dispatches to is the { name } that dispatch() addresses.'
  )
}

export function use<D extends MachineDef>(
  def: D,
  seed?: Partial<D['__context']> | (() => Partial<D['__context']>),
): ClientInstance<D> {
  if (!isStatorMachine(def)) throw new Error(notAMachine(def))
  // The live properties are defined dynamically below; the mapped view type
  // is the static mirror of that runtime work.
  const eager = typeof seed === 'object' ? seed : undefined
  const snapshot: Snapshot<object> | undefined = eager
    ? {
        value: [def.initial],
        context: { ...(def.context as object), ...eager },
      }
    : undefined
  const actor = createActor(def as AnyMachineDef, { snapshot })

  // Register with the element under construction so its lifecycle owns the actor.
  const bucket = collectors[collectors.length - 1]
  if (bucket)
    bucket.push({
      actor,
      seedThunk: typeof seed === 'function' ? seed : undefined,
    })

  const inst = Object.create(null) as Record<string | symbol, unknown>

  // Selectors + context keys as live getters reading the current snapshot.
  const selectorNames = Object.keys(def.selectors)
  const contextNames = Object.keys(def.context as object)
  for (const key of new Set([...selectorNames, ...contextNames])) {
    Object.defineProperty(inst, key, {
      enumerable: true,
      get: () => {
        const ctx = actor.getSnapshot().context
        const sel = def.selectors[key]
        // Client machines have no peers; pass a stub so the shared
        // SelectorMap signature holds.
        return sel ? sel(ctx, CLIENT_HELPERS) : (ctx as Record<string, unknown>)[key]
      },
    })
  }

  if (!('state' in inst)) {
    Object.defineProperty(inst, 'state', {
      enumerable: true,
      get: () => {
        const v = actor.getSnapshot().value
        return v[v.length - 1]
      },
    })
  }

  Object.defineProperty(inst, 'send', {
    enumerable: false,
    value: (event: { type: string; [k: string]: unknown } | string) =>
      actor.send(typeof event === 'string' ? ({ type: event } as never) : (event as never)),
  })
  Object.defineProperty(inst, '__actor', {
    enumerable: false,
    get: () => actor,
  })

  return inst as unknown as ClientInstance<D>
}

/** Extract the actor from a `use()` instance (for the binding loop). */
export function actorOf(inst: ClientInstanceBase): AnyActor {
  return inst.__actor
}

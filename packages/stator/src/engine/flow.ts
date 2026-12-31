import type { KeySchema, MachineAt, MachineAtKey } from './instance.ts'
import type { Claims, RegisteredClaims } from './register.ts'
import type {
  AnyMachineDef,
  CollectionKeys,
  CollectionSource,
  EmitNameOf,
  EventOf,
  FactOf,
  InstanceOf,
  KeyOf,
} from './types.ts'

/** A name for a session that is the same for as long as its state is kept,
 *  through every change of the id in its cookie. It is a label for a row and
 *  proves nothing: nothing takes one as an address. */
export type SessionRef = string & { readonly __statorSessionRef: true }

/** The key of a machine that has one, and `undefined` for one that does not. */
type KeyIn<D> = D extends { key: infer K extends KeySchema } ? KeyOf<K> : undefined

/** Where a fact came from. */
export interface Who<Source extends AnyMachineDef = AnyMachineDef> {
  /** The claims of the session behind the fact: `undefined` when a timer or
   *  `boot` raised it, and for a visitor with none. */
  claims<T = Claims>(): T | undefined
  /** The key of the instance that announced the fact. */
  readonly key: KeyIn<Source>
  /** The session behind the fact, when there is one. */
  readonly session: SessionRef | undefined
}

/** What a flow may read: a machine with one instance, a session machine (the
 *  one in the session behind the fact), or one instance of a machine with a
 *  key, which may name nothing. */
export type FlowPeer = AnyMachineDef | MachineAt<AnyMachineDef>

/** A flow's peers by name. One with a key may be absent. */
export type FlowPeers<T extends readonly FlowPeer[]> = {
  [P in T[number] as P extends MachineAt<infer D extends AnyMachineDef>
    ? D['name']
    : P extends AnyMachineDef
      ? P['name']
      : never]: P extends MachineAt<infer D extends AnyMachineDef>
    ? InstanceOf<D> | undefined
    : P extends AnyMachineDef
      ? InstanceOf<P>
      : never
}

/** The page a session has open, as presence names it. */
export interface PagePresence {
  /** The route's pattern, as discovery names it: `/r/:id`. */
  route: string
  /** The page's path params. */
  params: Record<string, string>
}

/** The name the session source goes by where sources are indexed. An app's
 *  machine cannot take it: names that start `__` are the framework's. */
export const SESSION_SOURCE = '__session'

type SessionSource = AnyMachineDef & {
  readonly name: typeof SESSION_SOURCE
  readonly key: undefined
  readonly __emits?: {
    names: 'claimsChanged'
    facts: {
      ended: { reason: 'cleared' | 'ended' | 'expired' }
      connected: PagePresence
      disconnected: PagePresence & { reason: 'asleep' | 'offline' }
    }
  }
}

/**
 * What the framework does to a session, for a flow to hear. It is no machine:
 * it holds nothing a page reads and takes no event. `claimsChanged` is
 * announced when a request changes the session's claims, with `who.claims()`
 * the new ones, before the request is answered. `ended` is announced when a
 * session clears itself (`cleared`), a flow ends it (`ended`) or its time
 * comes (`expired`), and `who.session` still names it.
 *
 * `connected` is announced when a session opens a live page it did not have
 * open, and `disconnected` when its last connection to that page goes. Two
 * tabs on one page are one arrival and one departure. `disconnected` says
 * why: `asleep` when the browser let the connection go because the tab was
 * hidden, and `offline` for anything else, such as a closed tab or a lost
 * network. A page that reconnects within 30 seconds never left, or within
 * the app's `realtime.offlineAfterMs`. A session that ends with a page open
 * is announced as `disconnected` from it, `offline`, before `ended`. Both are
 * this process's alone, and a restart announces nothing for the connections
 * it dropped, so a list kept from these facts is not one to persist.
 */
export const Sessions = {
  name: SESSION_SOURCE,
  lifecycle: 'session',
  emits: { claimsChanged: {}, ended: {}, connected: {}, disconnected: {} },
} as unknown as SessionSource

/** The name a collection goes by where sources are indexed, which no
 *  machine can take. */
export const collectionSourceName = (name: string): string => `__collection:${name}`

/** A source with no key and no session behind it. */
type KeylessSource = AnyMachineDef & { readonly key: undefined }

const isCollection = (value: unknown): value is CollectionSource =>
  typeof value === 'object' &&
  value !== null &&
  !('__isStatorMachine' in value) &&
  typeof (value as { subscribe?: unknown }).subscribe === 'function' &&
  typeof (value as { keys?: unknown }).keys === 'function'

/** One event for one instance. `to` makes one, and sends nothing itself. */
export interface Delivery {
  readonly __statorDelivery: true
  readonly target: AnyMachineDef | MachineAt<AnyMachineDef>
  readonly event: { type: string }
}

/**
 * Name one event for one instance. A machine with one instance is named by
 * itself, and a session machine means the one in the session behind the
 * fact. A machine with a key is named by `Machine.at(key)`, with a key that
 * is there for certain.
 */
export function to<D extends AnyMachineDef>(
  target: (KeyIn<D> extends undefined ? D : never) | MachineAtKey<D>,
  event: EventOf<D>,
): Delivery {
  return {
    __statorDelivery: true,
    target: target as AnyMachineDef | MachineAt<AnyMachineDef>,
    event,
  }
}

/** A value a claim can be matched on: one that is stored as it is written,
 *  and is compared as it stands. */
export type ClaimValue = string | number | boolean

/** The claims a session must hold to be one of those ended: some of the
 *  claims' own fields, each with the value it has to equal. */
export type ClaimsMatch<T> = {
  readonly [K in keyof T as NonNullable<T[K]> extends ClaimValue ? K : never]?: NonNullable<T[K]>
}

/** A session to end. `endSession` and `endSessions` make one, and end
 *  nothing themselves. */
export interface SessionEnd {
  readonly __statorSessionEnd: true
  /** One session, by its reference. */
  readonly session?: SessionRef
  /** Every session whose claims have these fields with these values. */
  readonly where?: Readonly<Record<string, ClaimValue>>
}

/** Refuse a match that could name more sessions than was meant: one with no
 *  fields names them all, and a field whose value was absent is dropped when
 *  the match is stored, which names more than was written. */
function checkedMatch(match: unknown): Record<string, ClaimValue> {
  const said = 'stator: endSessions(…)'
  if (typeof match !== 'object' || match === null || Array.isArray(match)) {
    throw new Error(`${said} takes the claims to match, as an object of fields and values.`)
  }
  const fields = Object.entries(match)
  if (fields.length === 0) {
    throw new Error(`${said} was given no fields, which would end every session.`)
  }
  for (const [field, value] of fields) {
    const usable =
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    if (!usable) {
      const got = value === null ? 'null' : Number.isNaN(value) ? 'NaN' : typeof value
      throw new Error(
        `${said} was given ${got} for "${field}". ` +
          'A field is matched on a string, a number or a boolean, and no session was ended.',
      )
    }
  }
  return Object.fromEntries(fields) as Record<string, ClaimValue>
}

/**
 * End a session other than the one whose request is being served: sign a
 * person out everywhere, cut off an account that was suspended. What is
 * stored for the session is deleted, its live pages are disconnected, and
 * the session source announces `ended`.
 *
 * It takes effect only as something a flow's `send` returns, so a session is
 * ended because a machine announced a fact and for no other reason. Who may
 * cause that is the machine's guard to say. `endSession(session)` names one
 * session by its reference, and `endSessions` every session of a person or a
 * group.
 *
 * A session that is ended cannot be used from that moment. Those with a
 * live page are ended at once, and the rest as they are next used or as the
 * framework finds them, which it does in the background.
 *
 * A machine that ends a session should name one it already holds, and not
 * take a reference from an event: an event is what a browser sent.
 */
export function endSession(session: SessionRef): SessionEnd {
  return { __statorSessionEnd: true, session }
}

/**
 * End every session whose claims have the fields named, with the values
 * given, compared as they stand: `'7'` is not `7`, and a session whose
 * claims lack a field is not matched. It covers the sessions whose claims
 * were written before it was returned, so a person who signs in again
 * afterwards is not cut off. Like `endSession`, it takes effect only as
 * something a flow's `send` returns.
 */
export function endSessions<T = RegisteredClaims>(
  match: [T] extends [never] ? 'name the claims type: endSessions<Claims>({ … })' : ClaimsMatch<T>,
): SessionEnd {
  return { __statorSessionEnd: true, where: checkedMatch(match) }
}

export interface FlowHelpers<Source extends AnyMachineDef, Peers extends readonly FlowPeer[]> {
  readonly peers: FlowPeers<Peers>
  readonly who: Who<Source>
}

/** What a `when` that let the fact through hands to `send`. */
type Passed<G> = Exclude<G, false | null | undefined | 0 | ''>

/** What a flow's `send` may answer: an event for an instance, a session to
 *  end, several of either, or nothing. */
export type Sent = Delivery | SessionEnd | readonly (Delivery | SessionEnd)[] | null | undefined

export interface FlowConfig<
  Source extends AnyMachineDef,
  Name extends EmitNameOf<Source>,
  Peers extends readonly FlowPeer[],
  G,
> {
  from: Source
  /** One fact, or several that are handled alike. */
  event: Name | readonly Name[]
  /** The machines this rule reads, worked out from where the fact came from.
   *  Each is made ready before `when` is asked. */
  peers?: (who: Who<Source>) => Peers
  /** Whether to act on the fact at all. Synchronous, and reads only the
   *  fact, the peers and where the fact came from. What it returns is handed
   *  to `send`, and anything falsy refuses. */
  when?: (fact: FactOf<Source, Name>, helpers: FlowHelpers<Source, Peers>) => G
  /** What to send, and to which instance. Synchronous. Returning nothing
   *  sends nothing. */
  send: (fact: FactOf<Source, Name>, helpers: FlowHelpers<Source, Peers>, passed: Passed<G>) => Sent
}

/**
 * A flow that hears a keyed collection. A collection announces one thing,
 * `changed`, with the keys written and the keys removed since it last did:
 * one fact for a batch of writes, not one for each record. Nobody is behind
 * it, so `who` names no session and a session machine cannot be sent to.
 */
export interface CollectionFlowConfig<Peers extends readonly FlowPeer[], G> {
  from: CollectionSource
  event: 'changed'
  peers?: (who: Who<KeylessSource>) => Peers
  when?: (change: CollectionKeys, helpers: FlowHelpers<KeylessSource, Peers>) => G
  send: (
    change: CollectionKeys,
    helpers: FlowHelpers<KeylessSource, Peers>,
    passed: Passed<G>,
  ) => Sent
}

/** A flow as the server runs it, with its types let go. */
export interface FlowDef {
  readonly __isStatorFlow: true
  readonly from: AnyMachineDef
  /** The collection the flow hears, when it hears one. `from` is then a
   *  stand-in that carries the name the collection is indexed under. */
  readonly collection?: CollectionSource
  readonly events: readonly string[]
  readonly peers?: (who: Who) => readonly FlowPeer[]
  readonly when?: (fact: unknown, helpers: FlowHelpers<AnyMachineDef, FlowPeer[]>) => unknown
  readonly send: (
    fact: unknown,
    helpers: FlowHelpers<AnyMachineDef, FlowPeer[]>,
    passed: unknown,
  ) => Sent
}

/**
 * One rule between machines: when `from` announces `event`, decide whether
 * to act, and say what to send and to which instance. A flow holds no state,
 * no page reads it and no browser sends to it. Machines neither listen to
 * one another nor send to one another: a flow is where that is written.
 */
export function defineFlow<const Peers extends readonly FlowPeer[] = [], G = true>(
  config: CollectionFlowConfig<Peers, G>,
): FlowDef
export function defineFlow<
  Source extends AnyMachineDef,
  const Name extends EmitNameOf<Source>,
  const Peers extends readonly FlowPeer[] = [],
  G = true,
>(config: FlowConfig<Source, Name, Peers, G>): FlowDef
export function defineFlow(config: {
  from: AnyMachineDef | CollectionSource
  event: string | readonly string[]
  peers?: unknown
  when?: unknown
  send: unknown
}): FlowDef {
  const collection = isCollection(config.from) ? config.from : undefined
  return {
    __isStatorFlow: true,
    from: collection
      ? ({ name: collectionSourceName(collection.name), emits: { changed: {} } } as never)
      : (config.from as AnyMachineDef),
    ...(collection ? { collection } : {}),
    events: (typeof config.event === 'string' ? [config.event] : config.event) as readonly string[],
    peers: config.peers as FlowDef['peers'],
    when: config.when as FlowDef['when'],
    send: config.send as FlowDef['send'],
  }
}

export function isFlow(value: unknown): value is FlowDef {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __isStatorFlow?: unknown }).__isStatorFlow === true
  )
}

import type { StandardSchemaV1 } from './standard-schema.ts'
import type { EventDef } from './types.ts'

/** A schema for an event's payload: any Standard Schema validator whose
 *  output is an object. */
export type PayloadSchema = StandardSchemaV1<unknown, object>

/** Type-level only. Each member of a union made by `events()` carries, under
 *  this key, the event as a sender outside the machine writes it (the
 *  schema's input), or `SameAsOutput`. Optional and symbol-keyed, so a
 *  handler never sees it. */
export declare const CHECKED: unique symbol

const SERVER_ONLY = Symbol.for('@statorjs/stator/server-only')
const EVENT_MAP = Symbol.for('@statorjs/stator/event-map')
const EVENT_DEFS = Symbol.for('@statorjs/stator/event-defs')

/** An event the browser may not send. Made by `serverOnly`. */
export interface ServerOnly<Out extends object, In = Out> {
  readonly [SERVER_ONLY]: true
  readonly schema: PayloadSchema | null
  /** Type-level only. */
  readonly __types?: { input: In; output: Out }
}

/** One entry of an `events()` map. */
export type EventEntry = PayloadSchema | ServerOnly<object, unknown> | null

/** The schema map of a machine: event type → payload schema, `null` for an
 *  event with no payload. */
export type EventMap = Record<string, EventEntry>

type OutputOf<T> = T extends null
  ? // biome-ignore lint/complexity/noBannedTypes: "no payload" is the empty object type
    {}
  : T extends ServerOnly<infer Out, unknown>
    ? Out
    : T extends StandardSchemaV1
      ? StandardSchemaV1.InferOutput<T>
      : never

type InputOf<T> = T extends null
  ? // biome-ignore lint/complexity/noBannedTypes: "no payload" is the empty object type
    {}
  : T extends ServerOnly<object, infer In>
    ? In
    : T extends StandardSchemaV1
      ? StandardSchemaV1.InferInput<T>
      : never

type Simplify<T> = T extends unknown ? { [K in keyof T]: T[K] } : never

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

/** What the brand holds when a schema's input and output are the same type,
 *  which is most schemas: a name, where repeating the payload would double
 *  every hover. */
export interface SameAsOutput {
  readonly sameAsOutput: true
}

type Brand<K extends string, In, Out> =
  Same<In, Out> extends true ? SameAsOutput : Simplify<{ type: K } & In>

/** The event union an `events()` map declares: each member is `{ type }` and
 *  the schema's output, which is what guards, actions and effects receive. */
export type EventsOf<M extends EventMap> = {
  [K in keyof M & string]: Simplify<
    { type: K } & OutputOf<M[K]> & {
        readonly [CHECKED]?: Brand<K, InputOf<M[K]>, OutputOf<M[K]>>
      }
  >
}[keyof M & string]

/**
 * Mark an event as one the browser may not send: `/__events` refuses it.
 * `serverOnly<T>()` types the payload and checks nothing at runtime, for
 * events server code raises from data it already trusts (an effect's
 * completion, a timer). `serverOnly(schema)` also validates where server code
 * dispatches it, for a payload that came from outside the process.
 */
// biome-ignore lint/complexity/noBannedTypes: "no payload" is the empty object type
export function serverOnly<T extends object = {}>(): ServerOnly<T>
export function serverOnly<S extends PayloadSchema>(
  schema: S,
): ServerOnly<StandardSchemaV1.InferOutput<S>, StandardSchemaV1.InferInput<S>>
export function serverOnly(schema?: PayloadSchema): ServerOnly<object, unknown> {
  return { [SERVER_ONLY]: true, schema: schema ?? null }
}

function isServerOnly(v: unknown): v is ServerOnly<object, unknown> {
  return typeof v === 'object' && v !== null && (v as Record<symbol, unknown>)[SERVER_ONLY] === true
}

/**
 * Declare a machine's events as a map of payload schemas, keyed by event
 * type. The value is typed as the event union, so `events: events({...})`
 * types a machine exactly as `events: {} as Union` does; at runtime it carries
 * the map for `defineMachine` to read.
 */
export function events<const M extends EventMap>(map?: M): EventsOf<M> {
  return { [EVENT_MAP]: map } as unknown as EventsOf<M>
}

const unlisted = new WeakSet<object>()

/** Whether a def's record came from `events()` called with no map, so that it
 *  lists nothing and cannot be checked against the chart. */
export function isUnlisted(defs: object): boolean {
  return unlisted.has(defs)
}

/**
 * What a machine declared, as its def holds it: one `EventDef` per event
 * type. Reads an `events()` value, or the record a def already holds (a def
 * spread back into `defineMachine` brings it under the same key). `undefined`
 * for anything else (`{} as Union`). `listed` is the machine's `serverOnly`
 * list, whose types are `trust: 'server'` as the marked ones are.
 */
export function readEvents(
  carrier: unknown,
  listed: readonly string[],
): Record<string, EventDef> | undefined {
  if (typeof carrier !== 'object' || carrier === null) return undefined
  const held = carrier as Record<symbol, unknown>
  const defs: Record<string, EventDef> = {}
  if (held[EVENT_DEFS] === true) {
    for (const [type, def] of Object.entries(carrier as Record<string, EventDef>)) {
      defs[type] = { ...def }
    }
  } else if (EVENT_MAP in held) {
    // `events()` with no argument is what an island bundle is left with once
    // the map has been taken out of it: declared, with nothing listed.
    if (held[EVENT_MAP] === undefined) unlisted.add(defs)
    for (const [type, entry] of Object.entries((held[EVENT_MAP] ?? {}) as EventMap)) {
      defs[type] = isServerOnly(entry)
        ? { schema: entry.schema, payload: true, trust: 'server' }
        : { schema: entry, payload: entry !== null, trust: 'client' }
    }
  } else {
    return undefined
  }
  for (const type of listed) {
    const def = defs[type]
    if (def) def.trust = 'server'
  }
  // Not enumerable: a def's record lists event types and nothing else.
  return Object.defineProperty(defs, EVENT_DEFS, { value: true })
}

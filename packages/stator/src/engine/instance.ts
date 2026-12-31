import type { StandardSchemaV1 } from './standard-schema.ts'

/**
 * How one instance of a machine is named. A machine with no key has one
 * instance, named by the machine. A machine with a key has an instance per
 * key, and each is named by the machine and the key together.
 */

/** The values a key may be. A numeric id stays a number: `1` and `'1'` name
 *  two instances. */
export type InstanceKey = string | number

/**
 * One instance of a machine that has a key: what `Machine.at(key)` returns.
 * It is taken wherever a machine is named, by a page, a route's `dispatch`
 * and `app.dispatch`.
 */
export interface MachineAt<D = unknown, K = InstanceKey | null | undefined> {
  readonly __statorMachineAt: true
  readonly def: D
  /** The key as it was given, to be checked against the machine's schema.
   *  `null` or `undefined` when there was none to give. The type keeps
   *  whether there was one for certain: a page may name an instance with a
   *  key that may be absent, and a send may not. */
  readonly key: K
}

/** `Machine.at(key)` with a key that is there for certain. */
// biome-ignore lint/complexity/noBannedTypes: `{}` is every value but null and undefined
export type MachineAtKey<D = unknown> = MachineAt<D, {}>

export function isMachineAt(value: unknown): value is MachineAt {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { __statorMachineAt?: unknown }).__statorMachineAt === true
  )
}

/**
 * The name of one instance, as every registry and every page knows it:
 * the machine's name, and for a machine with a key the key after it, as
 * `Orders["acme"]` or `Orders[42]`. A machine's own name holds no `[`, so
 * the two parts come apart again.
 */
export function instanceId(name: string, key?: InstanceKey): string {
  return key === undefined ? name : `${name}[${JSON.stringify(key)}]`
}

/** The machine an instance id names. */
export function machineNameOf(id: string): string {
  const open = id.indexOf('[')
  return open === -1 ? id : id.slice(0, open)
}

/** The key an instance id names, `undefined` for a machine's one instance and
 *  for an id whose key is not a string or a number. */
export function keyOf(id: string): InstanceKey | undefined {
  const open = id.indexOf('[')
  if (open === -1 || !id.endsWith(']')) return undefined
  try {
    const key: unknown = JSON.parse(id.slice(open + 1, -1))
    return typeof key === 'string' || (typeof key === 'number' && Number.isFinite(key))
      ? key
      : undefined
  } catch {
    return undefined
  }
}

/** The schema of a key: one whose output is a string or a number. */
// biome-ignore lint/suspicious/noExplicitAny: a key's input is whatever its schema takes
export type KeySchema = StandardSchemaV1<any, InstanceKey>

/**
 * How a machine is named where an event is sent: a machine with one instance
 * by itself, and a machine with a key by one of its instances, `Machine.at(key)`.
 * Naming a machine that has a key without one is a type error, and so is a
 * key that may be absent: narrow it first.
 */
export type NamedMachine<D> = MachineAtKey<D> | (D extends { key: KeySchema } ? never : D)

/** A key that fits its machine's schema, or why it does not. */
export type CheckedKey = { key: InstanceKey } | { refused: string }

/**
 * A key against the schema its machine declares. The key is the schema's
 * output, so a schema that turns `'42'` from a URL into `42` names the
 * instance `42`. A key is checked where a request first names it, before
 * anything is loaded or asked, so the schema answers at once: one that
 * validates asynchronously is refused.
 */
export function checkKey(schema: StandardSchemaV1, raw: unknown): CheckedKey {
  const result = schema['~standard'].validate(raw)
  if (result instanceof Promise) {
    return { refused: 'its key schema validates asynchronously, and a key is checked at once' }
  }
  if (result.issues) {
    return { refused: result.issues.map((issue) => issue.message).join('; ') || 'invalid key' }
  }
  const key = result.value
  if (typeof key === 'string' || (typeof key === 'number' && Number.isFinite(key))) return { key }
  return { refused: 'a key is a string or a number' }
}

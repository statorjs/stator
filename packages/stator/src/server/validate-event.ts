import { isUnlisted } from '../engine/events.ts'
import type {
  AnyMachineDef,
  EventObject,
  Refusal,
  RefusalIssue,
  StandardSchemaV1,
} from '../engine/index.ts'

/** The most issues one refusal carries. A payload with more wrong with it
 *  than this is not being filled in by a person. */
const MAX_ISSUES = 32

type IncomingEvent = { type: string; [key: string]: unknown }

/**
 * Check an event that came from outside against what its machine declared
 * with `events()`, and hand back what the machine should be sent.
 *
 * Every door an outside event comes through calls this once: `/__events`, an
 * API route's `dispatch`, and `dispatchToApp`. An event the engine raises (an
 * effect's completion, a timer, an emit) is already a schema's output and is
 * never passed here.
 *
 * - The machine declared no map (`events: {} as Union`): the event as given.
 * - The event has no payload (`null`): `{ type }`, whatever else was sent.
 * - `serverOnly<T>()`: the event as given. It is typed, and server code is
 *   its only sender.
 * - A schema: its output with `type` put back, or a refusal with the
 *   schema's issues.
 *
 * Throws for an event the map does not declare, and for a schema whose
 * output is not an object. Both are mistakes in the machine, not in the
 * request, so neither is a refusal.
 */
export async function validateEvent(
  def: AnyMachineDef,
  event: IncomingEvent,
): Promise<{ event: EventObject; refusal?: undefined } | { refusal: Refusal; event?: undefined }> {
  // A machine whose map was taken out, as an island's is, checks nothing.
  if (isUnlisted(def.events)) return { event }
  const declared = Object.hasOwn(def.events, event.type) ? def.events[event.type] : undefined
  if (!declared) {
    throw new Error(
      `stator: machine "${def.name}" was sent "${event.type}", which its events() map does not ` +
        'declare. Add it to the map (null for an event with no payload).',
    )
  }
  if (!declared.payload) return { event: { type: event.type } }
  if (!declared.schema) return { event }

  const { type, ...payload } = event
  const result = await declared.schema['~standard'].validate(payload)
  if (result.issues) {
    return {
      refusal: schemaRefusal(await issuesWithAbsentFields(declared.schema, payload, result.issues)),
    }
  }
  const value: unknown = result.value
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(
      `stator: the schema for "${type}" on machine "${def.name}" produced ` +
        `${value === null ? 'null' : Array.isArray(value) ? 'an array' : `a ${typeof value}`}. ` +
        "An event's payload is an object.",
    )
  }
  // `type` last: a schema cannot rename the event.
  return { event: { ...value, type } }
}

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Blob)

/**
 * The issues to report for a value that failed its schema.
 *
 * A field that was not sent at all is not in the value: an empty number
 * input and a radio group with nothing picked send nothing. A validator may
 * answer an absent key with a message of its own ("Invalid key: Expected
 * ...") where it would answer the same field given as `undefined` with the
 * message the app wrote for it. So when an issue names a key the value does
 * not have, the value is checked once more with those keys present and
 * `undefined`, and that run's issues are the ones reported.
 *
 * The second run only supplies messages. A value that failed is refused
 * whatever the second run says, so this never lets through what the schema
 * turned away.
 */
export async function issuesWithAbsentFields(
  schema: StandardSchemaV1,
  value: unknown,
  issues: ReadonlyArray<StandardSchemaV1.Issue>,
): Promise<ReadonlyArray<StandardSchemaV1.Issue>> {
  if (!isFields(value)) return issues
  let filled: Fields | undefined
  for (const issue of issues) {
    const path = (issue.path ?? []).map((segment) =>
      typeof segment === 'object' && segment !== null ? segment.key : segment,
    )
    if (path.length === 0 || !path.every((key) => typeof key === 'string')) continue
    // Walk to the field's parent, copying each object on the way so the
    // value that was sent is left as it was.
    const root: Fields = filled ?? { ...value }
    let at = root
    let reached = true
    for (const key of path.slice(0, -1) as string[]) {
      const next = Object.hasOwn(at, key) ? at[key] : undefined
      if (!isFields(next)) {
        reached = false
        break
      }
      const copy = { ...next }
      at[key] = copy
      at = copy
    }
    const last = path.at(-1) as string
    if (!reached || Object.hasOwn(at, last)) continue
    at[last] = undefined
    filled = root
  }
  if (!filled) return issues
  const again = await schema['~standard'].validate(filled)
  return again.issues ?? issues
}

/** The refusal a failed schema becomes, at every door that checks one: an
 *  event's payload and a command route's body answer in the same shape. */
export function schemaRefusal(issues: ReadonlyArray<StandardSchemaV1.Issue>): Refusal {
  return {
    code: 'invalid',
    source: 'schema',
    issues: issues.slice(0, MAX_ISSUES).map(issueOf),
  }
}

function issueOf(issue: StandardSchemaV1.Issue): RefusalIssue {
  return {
    path: (issue.path ?? []).map((segment) => {
      const key = typeof segment === 'object' && segment !== null ? segment.key : segment
      return typeof key === 'number' ? key : String(key)
    }),
    message: issue.message,
  }
}

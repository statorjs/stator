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
  if (!def.events) return { event }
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
  if (result.issues) return { refusal: schemaRefusal(result.issues) }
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

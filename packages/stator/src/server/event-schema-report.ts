import { type AnyMachineDef, describeMachine } from '../engine/index.ts'

/** `events.schemas`: what happens about a machine event with no schema. */
export type EventSchemasMode = 'off' | 'warn' | 'require'

export interface MachineWithoutSchemas {
  machine: string
  /** Whether the machine declares its events with `events()`. `false`: its
   *  events are a type only (`{} as Events`), and all of them are listed. */
  map: boolean
  /** Event types with no schema, sorted. */
  events: string[]
}

/**
 * The events a machine has not declared, per machine. From 4.0 every event
 * of a `defineMachine` machine is declared in its `events()` map; this is the
 * list of what is not there yet. Declared is the test, not "has a schema":
 * an event declared with `serverOnly<T>()` is typed, has no schema, and is
 * not listed.
 *
 * An event is known when the def names it as data: a key of a state's `on` or
 * of the machine-level `on`, an `after` send, a `subscribes` delivery, a
 * `serverOnly` name. A member of a hand-written union that nothing handles is
 * erased with the type and cannot be seen here.
 *
 * Pure, and reads loaded defs only: a machine that is never loaded is not in
 * the list. A machine with nothing missing is left out.
 */
export function eventsWithoutSchema(defs: readonly AnyMachineDef[]): MachineWithoutSchemas[] {
  const out: MachineWithoutSchemas[] = []
  for (const def of defs) {
    const described = describeMachine(def)
    const known = new Set<string>(described.events)
    for (const state of Object.values(described.states)) {
      for (const timer of state.after) known.add(timer.send)
    }
    for (const s of described.subscribes) known.add(s.dispatch)
    for (const s of described.collectionSubscribes) if (s.dispatch !== null) known.add(s.dispatch)
    for (const type of described.serverOnly) known.add(type)
    const declared = def.events
    const missing = [...known].filter((type) => !declared || !Object.hasOwn(declared, type)).sort()
    if (missing.length > 0) {
      out.push({ machine: def.name, map: declared !== undefined, events: missing })
    }
  }
  return out.sort((a, b) => a.machine.localeCompare(b.machine))
}

/** The report as it is printed, or `undefined` when there is nothing to say. */
export function formatEventSchemaReport(
  report: readonly MachineWithoutSchemas[],
  mode: EventSchemasMode,
): string | undefined {
  if (mode === 'off' || report.length === 0) return undefined
  const events = report.reduce((n, m) => n + m.events.length, 0)
  const head =
    mode === 'require'
      ? `stator: ${count(events, 'event')} on ${count(report.length, 'machine')} ` +
        `${events === 1 ? 'is' : 'are'} not declared in an events() map, and events.schemas is "require".`
      : `stator: ${count(events, 'event')} on ${count(report.length, 'machine')} ` +
        `${events === 1 ? 'is' : 'are'} not declared in an events() map. 4.0 requires every event to be.`
  const lines = report.map(
    (m) => `  ${m.machine}: ${m.events.join(', ')}${m.map ? '' : '  (events are a type only)'}`,
  )
  // Declared is not the same as having a schema: an event only the server
  // sends is declared with a type and needs no validator.
  const how =
    '  Declare each with a schema, null for no payload, or serverOnly<T>() for an event ' +
    'only the server sends (typed, no schema needed).'
  const foot = mode === 'require' ? how : `${how}\n  Set events.schemas to "off" to silence this.`
  return [head, ...lines, foot].join('\n')
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/**
 * The dev server's reporter: says the report once, and again only when it
 * has changed, so an edit that leaves the list alone prints nothing.
 */
export function eventSchemaReporter(
  mode: EventSchemasMode,
  write: (text: string, level: 'warn' | 'error') => void,
): (defs: readonly AnyMachineDef[]) => void {
  let last: string | undefined
  return (defs) => {
    const text = formatEventSchemaReport(eventsWithoutSchema(defs), mode)
    if (text === last) return
    const cleared = text === undefined && last !== undefined
    last = text
    if (text !== undefined) write(text, mode === 'require' ? 'error' : 'warn')
    else if (cleared) write('stator: every machine event is declared in an events() map.', 'warn')
  }
}

/** What `createApp` does at boot: throws under `require`, and is otherwise
 *  silent (the report belongs to the dev server). */
export function requireEventSchemas(
  defs: readonly AnyMachineDef[],
  mode: EventSchemasMode | undefined,
): void {
  if (mode !== 'require') return
  const text = formatEventSchemaReport(eventsWithoutSchema(defs), 'require')
  if (text !== undefined) throw new Error(text)
}

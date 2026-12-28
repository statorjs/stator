import { type AnyMachineDef, describeMachine } from '../engine/index.ts'

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

export interface AppMachineOpenEvents {
  machine: string
  /** Event types not marked `serverOnly`, sorted. */
  events: string[]
}

/**
 * The events of app machines that are not marked `serverOnly`, per machine.
 * A browser cannot send any event to an app machine today, so none of them
 * needs the mark yet. From 4.0 the mark is the only thing that keeps a
 * browser from sending an event, and one left unmarked is open to it.
 *
 * Reads the events the def names as data, as `eventsWithoutSchema` does. A
 * machine with every event marked is left out.
 */
export function appEventsOpenToBrowsers(defs: readonly AnyMachineDef[]): AppMachineOpenEvents[] {
  const out: AppMachineOpenEvents[] = []
  for (const def of defs) {
    if (def.lifecycle !== 'app') continue
    const described = describeMachine(def)
    const known = new Set<string>(described.events)
    for (const state of Object.values(described.states)) {
      for (const timer of state.after) known.add(timer.send)
    }
    for (const s of described.subscribes) known.add(s.dispatch)
    for (const s of described.collectionSubscribes) if (s.dispatch !== null) known.add(s.dispatch)
    for (const type of Object.keys(def.events ?? {})) known.add(type)
    const marked = new Set(described.serverOnly)
    const open = [...known].filter((type) => !marked.has(type)).sort()
    if (open.length > 0) out.push({ machine: def.name, events: open })
  }
  return out.sort((a, b) => a.machine.localeCompare(b.machine))
}

/** The report as it is printed, or `undefined` when there is nothing to say. */
export function formatAppEventsReport(report: readonly AppMachineOpenEvents[]): string | undefined {
  if (report.length === 0) return undefined
  const events = report.reduce((n, m) => n + m.events.length, 0)
  const head =
    `stator: ${count(events, 'event')} on ${count(report.length, 'app machine')} ` +
    `${events === 1 ? 'is' : 'are'} not marked serverOnly. A browser cannot send to an app ` +
    'machine today. 4.0 is planned to let a browser send any event that is not marked, ' +
    'so mark each one a browser should never send.'
  const lines = report.map((m) => `  ${m.machine}: ${m.events.join(', ')}`)
  const how =
    '  Declare each with serverOnly<T>(), or serverOnly(schema) to keep its schema. ' +
    'The mark changes nothing today.'
  return [head, ...lines, how].join('\n')
}

/**
 * The dev server's reporter for app machine events with no `serverOnly`
 * mark: says the report once, and again only when it has changed.
 */
export function appEventsReporter(
  write: (text: string) => void,
): (defs: readonly AnyMachineDef[]) => void {
  let last: string | undefined
  return (defs) => {
    const text = formatAppEventsReport(appEventsOpenToBrowsers(defs))
    if (text === last) return
    const cleared = text === undefined && last !== undefined
    last = text
    if (text !== undefined) write(text)
    else if (cleared) write('stator: every app machine event is marked serverOnly.')
  }
}

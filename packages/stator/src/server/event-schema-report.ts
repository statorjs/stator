import { type AnyMachineDef, describeMachine } from '../engine/index.ts'

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

export interface OpenMachineryEvents {
  machine: string
  /** Event types a timer sends or a subscription delivers, not marked
   *  `serverOnly`, sorted. */
  events: string[]
}

/**
 * The events a browser may send that the machine's own machinery sends: on a
 * shared machine with an `access` rule, each event an `after` timer sends or a
 * subscription delivers that is not marked `serverOnly`. A browser the rule
 * lets in may send such an event itself, as though the timer had fired or the
 * other machine had emitted.
 *
 * An event a person is meant to send is not listed, and neither is anything
 * on a machine with no rule, which no browser reaches.
 */
export function machineryEventsOpenToBrowsers(
  defs: readonly AnyMachineDef[],
): OpenMachineryEvents[] {
  const out: OpenMachineryEvents[] = []
  for (const def of defs) {
    if (def.lifecycle !== 'shared' || !def.access) continue
    const described = describeMachine(def)
    const machinery = new Set<string>()
    for (const state of Object.values(described.states)) {
      for (const timer of state.after) machinery.add(timer.send)
    }
    for (const s of described.subscribes) machinery.add(s.dispatch)
    for (const s of described.collectionSubscribes) {
      if (s.dispatch !== null) machinery.add(s.dispatch)
    }
    const marked = new Set(described.serverOnly)
    const open = [...machinery].filter((type) => !marked.has(type)).sort()
    if (open.length > 0) out.push({ machine: def.name, events: open })
  }
  return out.sort((a, b) => a.machine.localeCompare(b.machine))
}

/** The report as it is printed, or `undefined` when there is nothing to say. */
export function formatOpenEventsReport(report: readonly OpenMachineryEvents[]): string | undefined {
  if (report.length === 0) return undefined
  const events = report.reduce((n, m) => n + m.events.length, 0)
  const head =
    `stator: ${count(events, 'event')} on ${count(report.length, 'shared machine')} ` +
    `${events === 1 ? 'is' : 'are'} sent by a timer or a subscription and not marked ` +
    'serverOnly, so a browser the access rule lets in may send ' +
    `${events === 1 ? 'it' : 'them'} too.`
  const lines = report.map((m) => `  ${m.machine}: ${m.events.join(', ')}`)
  const how = '  Declare each with serverOnly<T>(), or serverOnly(schema) to keep its schema.'
  return [head, ...lines, how].join('\n')
}

/**
 * The dev server's reporter for those events: says the report once, and again
 * only when it has changed.
 */
export function openEventsReporter(
  write: (text: string) => void,
): (defs: readonly AnyMachineDef[]) => void {
  let last: string | undefined
  return (defs) => {
    const text = formatOpenEventsReport(machineryEventsOpenToBrowsers(defs))
    if (text === last) return
    const cleared = text === undefined && last !== undefined
    last = text
    if (text !== undefined) write(text)
    else if (cleared) {
      write('stator: every event a timer or a subscription sends is marked serverOnly.')
    }
  }
}

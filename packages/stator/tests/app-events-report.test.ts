import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { type AnyMachineDef, defineMachine, events, serverOnly } from '../src/engine/index.ts'
import { createDevApp } from '../src/server/dev.ts'
import {
  formatOpenEventsReport,
  machineryEventsOpenToBrowsers,
  openEventsReporter,
} from '../src/server/event-schema-report.ts'

/** Events a browser may send that a timer or a subscription also sends. */

const Source = defineMachine({
  name: 'Source',
  lifecycle: 'shared',
  emits: { pinged: null },
  context: {},
  initial: 'a',
  states: { a: {} },
})

const chart = () => ({
  events: events({
    GO: null,
    TICK: null,
    HEARD: null,
    DONE: serverOnly<{ n: number }>(),
  }),
  subscribes: [{ from: Source, event: 'pinged', dispatch: 'HEARD' }],
  context: {},
  initial: 'a',
  states: {
    a: {
      on: { GO: () => {}, DONE: () => {} },
      after: [{ delay: 10, send: { type: 'TICK' as const } }],
    },
  },
})

/** A browser reaches it: GO is a person's, TICK and HEARD are machinery. */
const Open = defineMachine({
  ...chart(),
  name: 'Open',
  lifecycle: 'shared',
  access: () => true,
} as never)

/** The same chart with no rule: no browser reaches it. */
const Own = defineMachine({ ...chart(), name: 'Own', lifecycle: 'shared' } as never)

/** Its timer's event is marked. */
const Marked = defineMachine({
  name: 'Marked',
  lifecycle: 'shared',
  access: () => true,
  events: events({ GO: null, TICK: serverOnly<Record<never, never>>() }),
  context: {},
  initial: 'a',
  states: { a: { on: { GO: () => {} }, after: [{ delay: 10, send: { type: 'TICK' } }] } },
})

/** A session machine is its owner's to send to, marked or not. */
const Session = defineMachine({
  name: 'Session',
  lifecycle: 'session',
  events: events({ TICK: null }),
  context: {},
  initial: 'a',
  states: { a: { after: [{ delay: 10, send: { type: 'TICK' } }] } },
})

const all = [Source, Open, Own, Marked, Session] as unknown as AnyMachineDef[]

describe('machineryEventsOpenToBrowsers', () => {
  it('lists a timer’s and a subscription’s unmarked events on a machine a browser reaches', () => {
    assert.deepEqual(machineryEventsOpenToBrowsers(all), [
      { machine: 'Open', events: ['HEARD', 'TICK'] },
    ])
  })

  it('lists nothing for a machine with no rule, a marked event or a session machine', () => {
    assert.deepEqual(
      machineryEventsOpenToBrowsers([Own, Marked, Session] as unknown as AnyMachineDef[]),
      [],
    )
  })
})

describe('formatOpenEventsReport', () => {
  it('says how many, names each machine and its events, and what to write', () => {
    const text = formatOpenEventsReport(machineryEventsOpenToBrowsers(all))!
    assert.match(
      text,
      /^stator: 2 events on 1 shared machine are sent by a timer or a subscription/,
    )
    assert.match(text, /\n {2}Open: HEARD, TICK\n/)
    assert.match(text, /serverOnly<T>\(\), or serverOnly\(schema\)/)
  })

  it('agrees in number for one event', () => {
    const text = formatOpenEventsReport([{ machine: 'M', events: ['A'] }])!
    assert.match(text, /^stator: 1 event on 1 shared machine is sent by/)
    assert.match(text, /may send it too\./)
  })

  it('is nothing when nothing is open', () => {
    assert.equal(formatOpenEventsReport([]), undefined)
  })
})

describe('the dev reporter', () => {
  it('reports once, again only when the list changes, and says when it is cleared', () => {
    const said: string[] = []
    const report = openEventsReporter((text) => said.push(text))
    report(all)
    report(all)
    assert.equal(said.length, 1)
    report([Marked] as unknown as AnyMachineDef[])
    assert.equal(
      said.at(-1),
      'stator: every event a timer or a subscription sends is marked serverOnly.',
    )
    assert.equal(said.length, 2)
  })

  it('says nothing for an app that never had one open', () => {
    const said: string[] = []
    openEventsReporter((text) => said.push(text))([Marked] as unknown as AnyMachineDef[])
    assert.deepEqual(said, [])
  })
})

describe('the dev app and those events', () => {
  // HallMachine and ArchiveMachine in this fixture are open, and mark none of
  // the events their timer and subscriptions send.
  const root = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/guard-sender')

  const warnedBy = async (nodeEnv: string): Promise<string> => {
    const printed: string[] = []
    const original = { warn: console.warn, env: process.env.NODE_ENV }
    console.warn = (...args) => void printed.push(args.join(' '))
    process.env.NODE_ENV = nodeEnv
    try {
      const app = await createDevApp({
        root,
        machinesDir: resolve(root, 'machines'),
        routesDir: resolve(root, 'routes'),
      })
      await app.close()
    } finally {
      console.warn = original.warn
      if (original.env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = original.env
    }
    return printed.join('\n')
  }

  it('lists them in development', async () => {
    const text = await warnedBy('development')
    assert.match(text, /ArchiveMachine: NOTE\n {2}HallMachine: RENAME, SWEEP/)
  })

  it('says nothing under test, where every test file boots an app', async () => {
    assert.doesNotMatch(await warnedBy('test'), /not marked serverOnly/)
  })
})

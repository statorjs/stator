import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { type AnyMachineDef, defineMachine, events, serverOnly } from '../src/engine/index.ts'
import { createDevApp } from '../src/server/dev.ts'
import {
  appEventsOpenToBrowsers,
  appEventsReporter,
  formatAppEventsReport,
} from '../src/server/event-schema-report.ts'

/** App machine events with no `serverOnly` mark, which 4.0 would open. */

const Source = defineMachine({
  name: 'Source',
  lifecycle: 'app',
  emits: { pinged: null },
  context: {},
  initial: 'a',
  states: { a: {} },
})

/** Every way a def names an event: handled, timed, delivered, declared. */
const Open = defineMachine({
  name: 'Open',
  lifecycle: 'app',
  events: events({
    GO: null,
    TICK: null,
    HEARD: null,
    STOP: null,
    DONE: serverOnly<{ n: number }>(),
  }),
  subscribes: [{ from: Source, event: 'pinged', dispatch: 'HEARD' }],
  context: {},
  initial: 'a',
  states: {
    a: { on: { GO: () => {}, DONE: () => {} }, after: [{ delay: 10, send: { type: 'TICK' } }] },
  },
  on: { STOP: () => {} },
})

const Closed = defineMachine({
  name: 'Closed',
  lifecycle: 'app',
  events: events({ A: serverOnly<{ n: number }>(), B: serverOnly<Record<never, never>>() }),
  context: {},
  initial: 'a',
  states: { a: { on: { A: () => {}, B: () => {} } } },
})

/** The older list marks an event as well as the map does. */
const Listed = defineMachine({
  name: 'Listed',
  lifecycle: 'app',
  events: {} as { type: 'A' } | { type: 'B' },
  serverOnly: ['A'],
  context: {},
  initial: 'a',
  states: { a: { on: { A: () => {}, B: () => {} } } },
})

/** A session machine is its owner's to send to, marked or not. */
const Session = defineMachine({
  name: 'Session',
  lifecycle: 'session',
  events: events({ GO: null }),
  context: {},
  initial: 'a',
  states: { a: { on: { GO: () => {} } } },
})

const all = [Source, Open, Closed, Listed, Session] as unknown as AnyMachineDef[]

describe('appEventsOpenToBrowsers', () => {
  it('lists each unmarked event an app machine names, and no session machine', () => {
    assert.deepEqual(appEventsOpenToBrowsers(all), [
      { machine: 'Listed', events: ['B'] },
      { machine: 'Open', events: ['GO', 'HEARD', 'STOP', 'TICK'] },
    ])
  })

  it('lists nothing when every event is marked, or the machine has none', () => {
    assert.deepEqual(appEventsOpenToBrowsers([Closed, Source] as unknown as AnyMachineDef[]), [])
  })
})

describe('formatAppEventsReport', () => {
  it('says how many, names each machine and its events, and what to write', () => {
    const text = formatAppEventsReport(appEventsOpenToBrowsers(all))!
    assert.match(text, /^stator: 5 events on 2 app machines are not marked serverOnly\./)
    assert.match(text, /\n {2}Listed: B\n {2}Open: GO, HEARD, STOP, TICK\n/)
    assert.match(text, /serverOnly<T>\(\), or serverOnly\(schema\)/)
  })

  it('agrees in number for one event on one machine', () => {
    const text = formatAppEventsReport([{ machine: 'M', events: ['A'] }])!
    assert.match(text, /^stator: 1 event on 1 app machine is not marked/)
  })

  it('is nothing when nothing is open', () => {
    assert.equal(formatAppEventsReport([]), undefined)
  })
})

describe('the dev reporter for app machine events', () => {
  it('reports once, again only when the list changes, and says when it is cleared', () => {
    const said: string[] = []
    const report = appEventsReporter((text) => said.push(text))
    report(all)
    report(all)
    assert.equal(said.length, 1)
    report([Listed] as unknown as AnyMachineDef[])
    assert.equal(said.length, 2)
    report([Closed] as unknown as AnyMachineDef[])
    assert.equal(said.at(-1), 'stator: every app machine event is marked serverOnly.')
    assert.equal(said.length, 3)
  })

  it('says nothing for an app that never had one open', () => {
    const said: string[] = []
    appEventsReporter((text) => said.push(text))([Closed] as unknown as AnyMachineDef[])
    assert.deepEqual(said, [])
  })
})

describe('the dev app and app machine events', () => {
  // HallMachine and ArchiveMachine in this fixture mark none of their events.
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
        events: { schemas: 'off' },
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
    assert.match(text, /ArchiveMachine: NOTE\n {2}HallMachine: BY_CLAIMS, RENAME, SWEEP/)
  })

  it('says nothing under test, where every test file boots an app', async () => {
    assert.doesNotMatch(await warnedBy('test'), /not marked serverOnly/)
  })
})

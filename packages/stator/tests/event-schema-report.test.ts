import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { type AnyMachineDef, defineMachine, events, serverOnly } from '../src/engine/index.ts'
import { createApp } from '../src/server/create-app.ts'
import { createDevApp } from '../src/server/dev.ts'
import {
  eventSchemaReporter,
  eventsWithoutSchema,
  formatEventSchemaReport,
} from '../src/server/event-schema-report.ts'

const Source = defineMachine({
  name: 'Source',
  lifecycle: 'app',
  emits: { pinged: null },
  context: {},
  initial: 'a',
  states: { a: {} },
})

/** Events as a type only: everything the def names is without a schema. */
const Typed = defineMachine({
  name: 'Typed',
  lifecycle: 'session',
  events: {} as
    | { type: 'GO' }
    | { type: 'STOP' }
    | { type: 'TICK' }
    | { type: 'DONE' }
    | { type: 'UNHANDLED' },
  subscribes: [{ from: Source, event: 'pinged', dispatch: 'HEARD' }],
  serverOnly: ['DONE'],
  context: {},
  initial: 'a',
  states: {
    a: { on: { GO: { to: 'b' } }, after: [{ delay: 10, send: { type: 'TICK' } }] },
    b: {},
  },
  on: { STOP: () => {} },
})

const Mapped = defineMachine({
  name: 'Mapped',
  lifecycle: 'session',
  events: events({ GO: null, DONE: serverOnly<{ n: number }>() }),
  context: {},
  initial: 'a',
  states: { a: { on: { GO: () => {}, DONE: () => {} } } },
})

const Quiet = defineMachine({
  name: 'Quiet',
  lifecycle: 'app',
  context: {},
  initial: 'a',
  states: { a: {} },
})

describe('eventsWithoutSchema', () => {
  it('lists every event a type-only machine names: handled, timed, delivered, server-only', () => {
    assert.deepStrictEqual(eventsWithoutSchema([Typed]), [
      // UNHANDLED is a member of the union that nothing names: the type is
      // erased, so it cannot be seen.
      { machine: 'Typed', map: false, events: ['DONE', 'GO', 'HEARD', 'STOP', 'TICK'] },
    ])
  })

  it('lists nothing for a machine whose map declares its events (a serverOnly<T>() one has no schema and is still declared), or one with no events', () => {
    assert.deepStrictEqual(eventsWithoutSchema([Mapped, Quiet, Source]), [])
  })

  it('lists what a map is missing, for a def that got past definition', () => {
    // `defineMachine` refuses this; a def assembled by hand does not go
    // through it, and the report is what catches it.
    const patched = {
      ...Mapped,
      states: { a: { on: { GO: () => {}, DONE: () => {}, EXTRA: () => {} } } },
    } as unknown as AnyMachineDef
    assert.deepStrictEqual(eventsWithoutSchema([patched]), [
      { machine: 'Mapped', map: true, events: ['EXTRA'] },
    ])
  })

  it('sorts machines by name', () => {
    const Another = defineMachine({
      name: 'Another',
      lifecycle: 'app',
      events: {} as { type: 'X' },
      context: {},
      initial: 'a',
      states: { a: { on: { X: () => {} } } },
    })
    assert.deepStrictEqual(
      eventsWithoutSchema([Typed, Another]).map((m) => m.machine),
      ['Another', 'Typed'],
    )
  })
})

describe('formatEventSchemaReport', () => {
  const report = eventsWithoutSchema([Typed])

  it('says how many, names each machine and its events, and how to silence it', () => {
    assert.equal(
      formatEventSchemaReport(report, 'warn'),
      [
        'stator: 5 events on 1 machine are not declared in an events() map. 4.0 requires every event to be.',
        '  Typed: DONE, GO, HEARD, STOP, TICK  (events are a type only)',
        '  Declare each with a schema, null for no payload, or serverOnly<T>() for an event only the server sends (typed, no schema needed).',
        '  Set events.schemas to "off" to silence this.',
      ].join('\n'),
    )
  })

  it('reads as an error under require', () => {
    assert.match(formatEventSchemaReport(report, 'require')!, /events\.schemas is "require"/)
    assert.doesNotMatch(formatEventSchemaReport(report, 'require')!, /silence/)
  })

  it('is nothing when off, or when nothing is missing', () => {
    assert.equal(formatEventSchemaReport(report, 'off'), undefined)
    assert.equal(formatEventSchemaReport([], 'warn'), undefined)
    assert.equal(formatEventSchemaReport([], 'require'), undefined)
  })
})

describe('the dev reporter', () => {
  const collect = (mode: 'off' | 'warn' | 'require') => {
    const said: Array<[string, string]> = []
    return { said, report: eventSchemaReporter(mode, (text, level) => said.push([level, text])) }
  }

  it('reports once, and again only when the list changes', () => {
    const { said, report } = collect('warn')
    report([Typed])
    report([Typed])
    report([Typed, Quiet])
    assert.equal(said.length, 1)
    assert.equal(said[0]![0], 'warn')
    report([Typed, Mapped].slice(1))
    assert.equal(said.length, 2)
    assert.match(said[1]![1], /every machine event is declared/)
    report([Mapped])
    assert.equal(said.length, 2)
  })

  it('says nothing for an app that never had a gap', () => {
    const { said, report } = collect('warn')
    report([Mapped])
    assert.deepStrictEqual(said, [])
  })

  it('reports at error level under require, and never when off', () => {
    const required = collect('require')
    required.report([Typed])
    assert.equal(required.said[0]![0], 'error')
    const off = collect('off')
    off.report([Typed])
    assert.deepStrictEqual(off.said, [])
  })
})

describe('createApp and events.schemas', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  // PlainDesk in this fixture declares its events as a type only.
  const root = resolve(here, 'fixtures/event-schemas')
  const boot = (schemas?: 'off' | 'warn' | 'require') =>
    createApp({
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
      ...(schemas ? { events: { schemas } } : {}),
    })

  it('throws under require, with the report', async () => {
    await assert.rejects(boot('require'), /PlainDesk: NOTE {2}\(events are a type only\)/)
  })

  it('starts, and prints nothing, under warn, off and the default', async () => {
    const printed: unknown[] = []
    const original = { warn: console.warn, error: console.error }
    console.warn = (...args) => void printed.push(args)
    console.error = (...args) => void printed.push(args)
    try {
      await boot()
      await boot('warn')
      await boot('off')
    } finally {
      Object.assign(console, original)
    }
    assert.deepStrictEqual(printed, [])
  })
})

describe('the dev app and events.schemas', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  // PlainDesk in this fixture declares its events as a type only.
  const root = resolve(here, 'fixtures/event-schemas')

  /** Boot a dev app as `stator dev` or `stator test` would, and return what
   *  it warned. */
  const warnedBy = async (nodeEnv: string, schemas?: 'off' | 'warn'): Promise<string> => {
    const printed: string[] = []
    const original = { warn: console.warn, env: process.env.NODE_ENV }
    console.warn = (...args) => void printed.push(args.join(' '))
    process.env.NODE_ENV = nodeEnv
    try {
      const app = await createDevApp({
        root,
        machinesDir: resolve(root, 'machines'),
        routesDir: resolve(root, 'routes'),
        ...(schemas ? { events: { schemas } } : {}),
      })
      await app.close()
    } finally {
      console.warn = original.warn
      if (original.env === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = original.env
    }
    return printed.join('\n')
  }
  const REPORT = /PlainDesk: NOTE {2}\(events are a type only\)/

  it('lists the events by default in development', async () => {
    assert.match(await warnedBy('development'), REPORT)
  })

  it('says nothing by default under test, where every test file boots an app', async () => {
    assert.doesNotMatch(await warnedBy('test'), /events\(\) map/)
  })

  it('still lists them under test when the config asks for warn', async () => {
    assert.match(await warnedBy('test', 'warn'), REPORT)
  })
})

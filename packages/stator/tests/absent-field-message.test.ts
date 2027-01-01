import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as v from 'valibot'
import {
  browserAllowed,
  defineMachine,
  events,
  type StandardSchemaV1,
} from '../src/engine/index.ts'
import { createApp } from '../src/server/create-app.ts'
import { issuesWithAbsentFields, validateEvent } from '../src/server/validate-event.ts'

/**
 * A field that was not sent is reported with the message the app wrote for
 * it. An empty number input and a radio group with nothing picked send
 * nothing, and a validator's own message for an absent key ("Invalid key:
 * Expected ...") is not one to show a visitor.
 */

const Party = v.object({
  name: v.string('A name is text.'),
  seats: v.pipe(
    v.number('A party has at least one seat.'),
    v.minValue(1, 'A party has at least one seat.'),
  ),
  ticket: v.picklist(['general', 'vip'], 'Pick a ticket type.'),
  address: v.optional(v.object({ city: v.string('Which city?') })),
})

const messages = async (schema: StandardSchemaV1, value: unknown) => {
  const first = await schema['~standard'].validate(value)
  const issues = await issuesWithAbsentFields(schema, value, first.issues ?? [])
  return issues.map((issue) => issue.message)
}

describe('issues for fields that were not sent', () => {
  it('uses the schema’s message for each missing field', async () => {
    assert.deepEqual(await messages(Party, { name: 'Ada' }), [
      'A party has at least one seat.',
      'Pick a ticket type.',
    ])
  })

  it('reaches a missing field inside an object that was sent', async () => {
    assert.deepEqual(await messages(Party, { name: 'Ada', seats: 2, ticket: 'vip', address: {} }), [
      'Which city?',
    ])
  })

  it('leaves the issues of fields that were sent as they are', async () => {
    assert.deepEqual(await messages(Party, { name: 7, seats: 0, ticket: 'vip' }), [
      'A name is text.',
      'A party has at least one seat.',
    ])
  })

  it('does not change the value it was given', async () => {
    const sent = { name: 'Ada', address: {} }
    await messages(Party, sent)
    assert.deepEqual(sent, { name: 'Ada', address: {} })
  })

  it('never turns a refusal into a pass', async () => {
    // Fails when `flag` is absent and passes when it is present, whatever it holds.
    const Odd: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (value) =>
          Object.hasOwn(value as object, 'flag')
            ? { value }
            : { issues: [{ message: 'flag is required', path: ['flag'] }] },
      },
    }
    assert.deepEqual(await messages(Odd, {}), ['flag is required'])
  })

  it('hands back the issues of a value that is not an object', async () => {
    assert.equal((await messages(Party, 'nope')).length, 1)
  })
})

describe('an event with a field left empty', () => {
  const Desk = defineMachine({
    name: 'AbsentDesk',
    lifecycle: 'session',
    events: events({ REGISTER: browserAllowed(Party) }),
    context: {},
    initial: 'open',
    states: { open: {} },
  })

  it('is refused with the app’s messages, at the fields', async () => {
    const { refusal } = await validateEvent(Desk, { type: 'REGISTER', name: 'Ada' })
    assert.deepEqual(refusal?.issues, [
      { path: ['seats'], message: 'A party has at least one seat.' },
      { path: ['ticket'], message: 'Pick a ticket type.' },
    ])
  })
})

describe('a route body with a field left empty', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const root = resolve(here, 'fixtures/form-body')

  it('is refused with the app’s message for a radio group with nothing picked', async () => {
    const app = await createApp({
      machinesDir: resolve(root, 'machines'),
      routesDir: resolve(root, 'routes'),
    })
    const res = await app.fetch(
      new Request('http://localhost/ticket', {
        method: 'POST',
        body: new URLSearchParams({ name: 'Ada' }),
      }),
    )
    assert.equal(res.status, 422)
    const { refusal } = (await res.json()) as {
      refusal: { issues: { path: string[]; message: string }[] }
    }
    assert.deepEqual(refusal.issues, [{ path: ['ticket'], message: 'Pick a ticket type.' }])
  })
})

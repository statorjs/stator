import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as v from 'valibot'
import { Email, MAX_SEATS_PER_PARTY, Name, Registration, Seats } from '../lib/schemas.ts'

/** The shape rules — one module of schemas, exercised once, run on both tiers. */

const ok = (schema: v.GenericSchema, value: unknown) => v.safeParse(schema, value).success

describe('Name', () => {
  it('wants two characters, trims first', () => {
    assert.equal(ok(Name, ' A '), false)
    assert.equal(v.parse(Name, ' Al '), 'Al')
  })
  it('caps at 60', () => {
    assert.equal(ok(Name, 'x'.repeat(61)), false)
    assert.equal(ok(Name, 'x'.repeat(60)), true)
  })
})

describe('Email', () => {
  it('wants something@something.tld', () => {
    assert.equal(ok(Email, 'nope'), false)
    assert.equal(ok(Email, 'a@b'), false)
    assert.equal(ok(Email, 'ada@lovelace.dev'), true)
  })
})

describe('Seats', () => {
  it('wants an integer between 1 and the party max', () => {
    for (const bad of [0, 2.5, Number.NaN, MAX_SEATS_PER_PARTY + 1, '1']) assert.equal(ok(Seats, bad), false, String(bad))
    assert.equal(ok(Seats, 1), true)
    assert.equal(ok(Seats, MAX_SEATS_PER_PARTY), true)
  })
})

describe('Registration', () => {
  it('normalizes: trimmed name, lowercased email, updates defaulting false', () => {
    const clean = v.parse(Registration, {
      name: '  Ada Lovelace ',
      email: ' Ada@Lovelace.DEV ',
      seats: 2,
      ticket: 'general',
    })
    assert.deepStrictEqual(clean, {
      name: 'Ada Lovelace',
      email: 'ada@lovelace.dev',
      seats: 2,
      ticket: 'general',
      updates: false,
    })
    assert.equal(v.parse(Registration, { name: 'Ada', email: 'a@b.c', seats: 1, ticket: 'vip', updates: true }).updates, true)
  })
  it('drops a key it does not declare', () => {
    const clean = v.parse(Registration, { name: 'Ada', email: 'a@b.c', seats: 1, ticket: 'vip', admin: true })
    assert.equal('admin' in clean, false)
  })
  it('names every field a rule rejects, in form order', () => {
    const result = v.safeParse(Registration, { name: 'X', email: 'not-an-email', seats: 0, ticket: 'nope' })
    assert.equal(result.success, false)
    assert.deepStrictEqual(
      result.issues?.map((i) => i.path?.[0]?.key),
      ['name', 'email', 'seats', 'ticket'],
    )
  })
})

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import type { Customer } from '../lib/customers.ts'
import CustomerEditor from '../machines/customer-editor.ts'

/**
 * One admin's editor, with no server: the organisation's list it reads is
 * handed to it, and its effects are held, so what the guards decide is all
 * that happens.
 */

const row = (id: number): Customer => ({
  id,
  name: `Customer ${id}`,
  email: `c${id}@test.example`,
  plan: 'team',
  seats: 3,
  active: true,
  created_at: new Date(0),
  version: 1,
})
const listed = new Map([13, 14].map((id) => [id, row(id)]))
const fields = { name: 'Held', email: 'held@test.example', plan: 'team' as const, seats: 3, active: true }
const save = (id: number) => ({ type: 'SAVE' as const, id, version: 1, ...fields })

const editor = () =>
  createActor(CustomerEditor, {
    claims: () => ({ staffId: 1, name: 'Ada Admin', org: 'northwind', role: 'admin' }),
    resolveHelpers: () => ({ peers: { OrgCustomers: { customer: (id: number) => listed.get(id) } } }),
    // The database is not asked here.
    onEffect: () => {},
  }).start()

describe('an admin’s editor', () => {
  it('holds a second form while the database answers the first, and says why', () => {
    const e = editor()
    assert.equal(e.send(save(13)).committed, true)
    assert.deepStrictEqual(e.getSnapshot().value, ['saving'])
    const second = e.send(save(14))
    assert.equal(second.committed, false)
    assert.equal(second.refusal?.code, 'busy')
    assert.match(second.refusal?.message ?? '', /still being saved/)
  })

  it('refuses a customer its organisation’s list does not have', () => {
    const e = editor()
    for (const event of [save(99), { type: 'DELETE' as const, id: 99 }, { type: 'ACTIVE' as const, id: 99 }]) {
      const answer = e.send(event)
      assert.equal(answer.committed, false)
      assert.equal(answer.refusal?.code, 'gone')
    }
    assert.deepStrictEqual(e.getSnapshot().value, ['ready'])
  })

  it('refuses a seat step past what a customer may hold', () => {
    const e = editor()
    assert.equal(e.send({ type: 'SEATS', id: 13, by: 1 }).committed, true)
    listed.set(13, { ...row(13), seats: 1 })
    assert.equal(e.send({ type: 'SEATS', id: 13, by: -1 }).committed, false)
    listed.set(13, row(13))
  })
})

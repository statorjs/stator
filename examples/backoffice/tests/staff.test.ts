import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import StaffMachine from '../machines/staff.ts'

describe('signing in', () => {
  it('is granted by the server and ended by the person', () => {
    const staff = createActor(StaffMachine).start()
    staff.send({ type: 'SIGNED_IN', staffId: 1, name: 'Ada Admin', org: 'northwind', role: 'admin' })
    assert.deepStrictEqual(staff.getSnapshot().value, ['signedIn'])
    staff.send({ type: 'SIGN_OUT' })
    assert.deepStrictEqual(staff.getSnapshot().context, { staffId: 0, name: '', org: '', role: '' })
  })
})

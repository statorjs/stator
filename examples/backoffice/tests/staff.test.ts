import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import StaffAdmin from '../machines/staff-admin.ts'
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

describe('an admin suspending someone', () => {
  const admin = () =>
    createActor(StaffAdmin, {
      claims: () => ({ staffId: 1, name: 'Ada Admin', org: 'northwind', role: 'admin' }),
      resolveHelpers: () => ({
        peers: {
          OrgStaff: {
            members: [
              { id: 1, name: 'Ada Admin', role: 'admin', suspended: false },
              { id: 2, name: 'Mia Viewer', role: 'viewer', suspended: false },
              { id: 3, name: 'Vic Viewer', role: 'viewer', suspended: false },
            ],
          },
        },
      }),
      // The database is not asked here.
      onEffect: () => {},
    }).start()

  it('refuses themself and someone outside the organisation, and holds a second while the first is saved', () => {
    const a = admin()
    assert.equal(a.send({ type: 'SUSPEND', id: 1 }).refusal?.code, 'yourself')
    assert.equal(a.send({ type: 'SUSPEND', id: 99 }).refusal?.code, 'not-a-member')
    assert.equal(a.send({ type: 'SUSPEND', id: 2 }).committed, true)
    assert.equal(StaffAdmin.selectors.about(a.getSnapshot().context)(2), 'working')
    assert.equal(a.send({ type: 'SUSPEND', id: 3 }).refusal?.code, 'busy')
  })
})

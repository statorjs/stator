import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import EditorMachine from '../machines/editor.ts'
import StaffMachine from '../machines/staff.ts'

// The guard reads the role from the session's claims, so the test gives the
// claims directly. Nobody signed in is a session with none.
function editorFor(role: 'admin' | 'viewer' | null) {
  return createActor(EditorMachine, {
    claims: () => (role ? { staffId: 1, name: 'Ada', role } : undefined),
  }).start()
}

describe('who may write', () => {
  it('an admin may', () => {
    assert.equal(editorFor('admin').send({ type: 'CHANGE' }).committed, true)
  })

  it('a viewer, or nobody, may not', () => {
    for (const role of ['viewer', null] as const) {
      const answer = editorFor(role).send({ type: 'CHANGE' })
      assert.equal(answer.committed, false)
      assert.equal(answer.refusal?.code, 'forbidden')
    }
  })
})

describe('signing in', () => {
  it('is granted by the server and ended by the person', () => {
    const staff = createActor(StaffMachine).start()
    assert.equal(StaffMachine.selectors.canEdit(staff.getSnapshot().context), false)
    staff.send({ type: 'SIGNED_IN', staffId: 1, name: 'Ada Admin', org: 'northwind', role: 'admin' })
    assert.deepStrictEqual(staff.getSnapshot().value, ['signedIn'])
    assert.equal(StaffMachine.selectors.canEdit(staff.getSnapshot().context), true)
    staff.send({ type: 'SIGN_OUT' })
    assert.deepStrictEqual(staff.getSnapshot().context, { staffId: 0, name: '', org: '', role: '' })
  })
})

describe('the last write', () => {
  it('is kept for the list page until it is cleared or replaced', () => {
    const editor = editorFor('admin')
    assert.equal(editor.getSnapshot().context.saved, null)
    editor.send({ type: 'WROTE', did: 'updated', id: 7, name: 'Ada Lovelace' })
    assert.deepStrictEqual(editor.getSnapshot().context.saved, { did: 'updated', id: 7, name: 'Ada Lovelace' })
    editor.send({ type: 'WROTE', did: 'deleted', id: 8, name: 'Grace Hopper' })
    assert.equal(editor.getSnapshot().context.saved?.did, 'deleted')
    editor.send({ type: 'CLEAR' })
    assert.equal(editor.getSnapshot().context.saved, null)
  })
})

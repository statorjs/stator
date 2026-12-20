import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createActor } from '@statorjs/stator/machine'
import EditorMachine from '../machines/editor.ts'
import StaffMachine from '../machines/staff.ts'

// A bare actor does not run effects, so these tests deliver the write's
// completion by hand and never open the database.

const fields = { name: 'Ada Lovelace', email: 'ada@example.test', plan: 'team', seats: 3, active: true } as const

// The guards ask StaffMachine one thing, so the test answers it directly.
function editorFor(role: 'admin' | 'viewer' | null) {
  return createActor(EditorMachine, {
    resolveHelpers: () => ({ peers: { StaffMachine: { canEdit: role === 'admin' } } }),
  }).start()
}

describe('who may write', () => {
  it('an admin starts a write', () => {
    const editor = editorFor('admin')
    editor.send({ type: 'CREATE', ...fields })
    assert.deepStrictEqual(editor.getSnapshot().value, ['saving'])
  })

  it('a viewer, or nobody, is refused before anything is written', () => {
    for (const role of ['viewer', null] as const) {
      const editor = editorFor(role)
      editor.send({ type: 'CREATE', ...fields })
      editor.send({ type: 'UPDATE', id: 1, ...fields })
      editor.send({ type: 'DELETE', id: 1 })
      assert.deepStrictEqual(editor.getSnapshot().value, ['idle'])
    }
  })
})

describe('signing in', () => {
  it('is granted by the server and ended by the person', () => {
    const staff = createActor(StaffMachine).start()
    assert.equal(StaffMachine.selectors.canEdit(staff.getSnapshot().context), false)
    staff.send({ type: 'SIGNED_IN', staffId: 1, name: 'Ada Admin', role: 'admin' })
    assert.deepStrictEqual(staff.getSnapshot().value, ['signedIn'])
    assert.equal(StaffMachine.selectors.canEdit(staff.getSnapshot().context), true)
    staff.send({ type: 'SIGN_OUT' })
    assert.deepStrictEqual(staff.getSnapshot().context, { staffId: 0, name: '', role: '' })
  })
})

describe('what the write came to', () => {
  it('a finished write is the outcome, until the page clears it', () => {
    const editor = editorFor('admin')
    editor.send({ type: 'UPDATE', id: 7, ...fields })
    editor.send({ type: 'WROTE', did: 'updated', id: 7, name: fields.name })
    assert.deepStrictEqual(editor.getSnapshot().value, ['idle'])
    assert.deepStrictEqual(editor.getSnapshot().context.outcome, {
      kind: 'done',
      did: 'updated',
      id: 7,
      name: fields.name,
    })
    editor.send({ type: 'CLEAR' })
    assert.deepStrictEqual(editor.getSnapshot().context.outcome, { kind: 'none' })
  })

  it('an email the database refused is a problem on the email field', () => {
    const editor = editorFor('admin')
    editor.send({ type: 'CREATE', ...fields })
    editor.send({ type: 'FAILED', field: 'email', message: 'taken' })
    assert.deepStrictEqual(editor.getSnapshot().value, ['idle'])
    assert.deepStrictEqual(editor.getSnapshot().context.outcome, {
      kind: 'problem',
      field: 'email',
      message: 'taken',
    })
  })

  it('a second write waits for the first: one session has one write in flight', () => {
    const editor = editorFor('admin')
    editor.send({ type: 'UPDATE', id: 1, ...fields })
    editor.send({ type: 'DELETE', id: 2 })
    assert.deepStrictEqual(editor.getSnapshot().value, ['saving'])
    // The completion of a write that is no longer awaited changes nothing.
    editor.send({ type: 'WROTE', did: 'updated', id: 1, name: fields.name })
    editor.send({ type: 'WROTE', did: 'deleted', id: 2, name: 'x' })
    assert.equal(editor.getSnapshot().context.outcome.kind, 'done')
    assert.equal((editor.getSnapshot().context.outcome as { did: string }).did, 'updated')
  })
})

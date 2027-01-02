import { createActor, type SessionRef } from '@statorjs/stator/machine'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import BookMachine, { type BookContext, MAX_ENTRIES } from '../machines/book.ts'

/** The book's rules, tested without a browser — events in, state out. */

const sign = (name: string, message: string) => ({
  type: 'SIGN' as const,
  name,
  message,
})

describe('the book', () => {
  it('records a signature, newest first, trimmed', () => {
    const actor = createActor(BookMachine).start()
    actor.send(sign('  Marisol  ', '  The web needed more guestbooks back.  '))
    actor.send(sign('Ketil', 'Signing from a train outside Bergen.'))
    const { entries } = actor.getSnapshot().context
    assert.equal(entries.length, 2)
    assert.equal(entries[0]!.name, 'Ketil')
    assert.equal(entries[1]!.name, 'Marisol')
    assert.equal(entries[1]!.message, 'The web needed more guestbooks back.')
  })

  it('refuses a nameless or empty signature', () => {
    const actor = createActor(BookMachine).start()
    actor.send(sign('   ', 'no name attached'))
    actor.send(sign('A Name', '   '))
    assert.equal((actor.getSnapshot().context.entries).length, 0)
  })

  it('refuses a message over 280 characters', () => {
    const actor = createActor(BookMachine).start()
    actor.send(sign('Longwind', 'x'.repeat(281)))
    assert.equal((actor.getSnapshot().context.entries).length, 0)
  })

  it('keeps only the latest signatures', () => {
    const actor = createActor(BookMachine).start()
    for (let i = 0; i < MAX_ENTRIES + 5; i++) {
      actor.send(sign(`Visitor ${i}`, `note ${i}`))
    }
    const { entries } = actor.getSnapshot().context
    assert.equal(entries.length, MAX_ENTRIES)
    assert.equal(entries[0]!.name, `Visitor ${MAX_ENTRIES + 4}`)
  })
})

describe('the person who signed', () => {
  const as = (session: string) => ({ system: false as const, claims: undefined, session: session as SessionRef })
  const hasSigned = (actor: { getSnapshot(): { context: BookContext } }, session: string) =>
    BookMachine.selectors.hasSigned(actor.getSnapshot().context)(session as SessionRef)

  it('is told they signed, when the rules took the signature', () => {
    const actor = createActor(BookMachine).start()
    actor.send(sign('June', 'hello'), as('june'))
    actor.send(sign('', 'anonymous drive-by'), as('nobody'))
    assert.equal(hasSigned(actor, 'june'), true)
    assert.equal(hasSigned(actor, 'nobody'), false)
  })

  it('is forgotten when their entry falls out of the book', () => {
    const actor = createActor(BookMachine).start()
    actor.send(sign('June', 'first'), as('june'))
    for (let i = 0; i < MAX_ENTRIES; i++) actor.send(sign(`Visitor ${i}`, 'later'))
    assert.equal(hasSigned(actor, 'june'), false)
    assert.equal(Object.keys(actor.getSnapshot().context.signedBy).length, 0)
  })
})

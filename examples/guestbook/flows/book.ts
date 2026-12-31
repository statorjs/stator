import { defineFlow, to } from '@statorjs/stator/server'
import BookMachine from '../machines/book.ts'
import VisitorMachine from '../machines/visitor.ts'

/** A visitor who signs is written into the one book everybody reads. The
 *  book checks the signature again when it arrives. */
export const recordSignature = defineFlow({
  from: VisitorMachine,
  event: 'SIGNED',
  send: (signed) => to(BookMachine, { type: 'RECORD_SIGNATURE', ...signed }),
})

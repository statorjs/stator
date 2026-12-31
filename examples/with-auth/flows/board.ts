import { defineFlow, to } from '@statorjs/stator/server'
import AuthMachine from '../machines/auth.ts'
import BoardMachine from '../machines/board.ts'
import PrefsMachine from '../machines/prefs.ts'

// A browser sends to its own AuthMachine and to nothing else. AuthMachine's
// guards decide what a person may do, and what it announces carries the
// identity the server holds for them. These flows are the only road from
// there to the machines everybody shares, so nothing reaches the board or
// the preferences that AuthMachine did not first allow.

/** A member's notice goes on the board, under the name the server knows. */
export const postNotice = defineFlow({
  from: AuthMachine,
  event: 'noticePosted',
  send: (posted) => to(BoardMachine, { type: 'ADD', ...posted }),
})

/** The board is asked to take a notice down. It checks for itself that the
 *  person asking wrote it. */
export const withdrawNotice = defineFlow({
  from: AuthMachine,
  event: 'withdrawRequested',
  send: (asked) => to(BoardMachine, { type: 'WITHDRAW', ...asked }),
})

/** A moderator pins or removes a notice. Only a moderator's AuthMachine
 *  announces this. */
export const moderateNotice = defineFlow({
  from: AuthMachine,
  event: 'moderationRequested',
  send: (asked) => to(BoardMachine, { type: 'MODERATE', ...asked }),
})

/** What a member watches is kept by who they are, not by their session, so
 *  it follows them to another browser. */
export const toggleWatch = defineFlow({
  from: AuthMachine,
  event: 'watchToggled',
  send: (toggled) => to(PrefsMachine, { type: 'TOGGLE', ...toggled }),
})

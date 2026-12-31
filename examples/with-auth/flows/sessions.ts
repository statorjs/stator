import { defineFlow, endSessions } from '@statorjs/stator/server'
import AuthMachine from '../machines/auth.ts'

/** What sign-in writes to a session's claims. */
interface Claims {
  userId: string
  role: string
}

// TEACHING MOMENT #10: ending somebody's sessions is the most dangerous thing
// in this app, and NOTHING HERE DECIDES WHO MAY DO IT. A flow acts on a fact
// a machine announced. The decision was made where the fact was announced:
// AuthMachine announces `signedOutEverywhere` only from `authenticated`, and
// the `userId` it carries is its own, from the database row it signed in
// with. A member can end their own sessions and nobody else's. If you add a
// way to sign *another* person out, write its guard on the machine that
// announces it.

/** Every session signed in as this member is ended: this browser's and any
 *  other they left signed in. */
export const signOutEverywhere = defineFlow({
  from: AuthMachine,
  event: 'signedOutEverywhere',
  send: (who) => endSessions<Claims>({ userId: who.userId }),
})

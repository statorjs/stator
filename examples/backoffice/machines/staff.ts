import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import type { Role } from '../lib/staff.ts'

/** The session's claims: who signed in, as the sign-in route recorded it. */
export type StaffClaims = { staffId: number; name: string; org: string; role: Role }

// The app's claims, said once. Every read of a session's claims is typed by
// it: `sender()`, a flow's `who.claims()`, `request.claims()`, `setClaims`.
declare module '@statorjs/stator/machine' {
  interface Register {
    claims: StaffClaims
  }
}

type StaffContext = { staffId: number; name: string; org: string; role: Role | '' }

const signedOut: StaffContext = { staffId: 0, name: '', org: '', role: '' }

/**
 * Who this session is. One per browser, addressed by the session cookie, so
 * no event anywhere carries a staff id.
 *
 * A password is checked against the database, and the database is async, so
 * the check cannot be this machine's guard. The sign-in route does it, and
 * tells the machine the result with `SIGNED_IN`. That event grants identity,
 * so it is `serverOnly`: a browser that posts it is refused before it reaches
 * the chart.
 */
export default defineMachine({
  name: 'StaffMachine',
  lifecycle: 'session',
  events: events({
    SIGNED_IN: serverOnly<StaffClaims>(),
    SIGN_OUT: browserAllowed(),
  }),
  context: signedOut,
  initial: 'anonymous',
  // A fresh start is not a sign-out. A deploy that changes this file discards
  // the snapshot, and the claims are what is left: they put the session back
  // where it was. `seed` is synchronous, so it cannot read the staff row
  // again, and the claims are trusted as they stand.
  seed: (session) => {
    const me = session.claims()
    return me ? { state: 'signedIn', context: { ...me } } : undefined
  },
  states: {
    anonymous: {
      on: {
        SIGNED_IN: {
          to: 'signedIn',
          do: (ctx, ev) => {
            ctx.staffId = ev.staffId
            ctx.name = ev.name
            ctx.org = ev.org
            ctx.role = ev.role
          },
        },
      },
    },
    signedIn: {
      on: {
        SIGN_OUT: {
          to: 'anonymous',
          do: (ctx) => {
            Object.assign(ctx, signedOut)
          },
        },
      },
    },
  },
  selectors: {
    isSignedIn: (ctx) => ctx.staffId !== 0,
    name: (ctx) => ctx.name,
    org: (ctx) => ctx.org,
    role: (ctx) => ctx.role,
    /** Whether this person may change customers, for a page to show or hide
     *  its controls. The editor's guard reads the role from the claims. */
    canEdit: (ctx) => ctx.role === 'admin',
  },
})

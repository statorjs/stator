import { defineFlow, Sessions, to } from '@statorjs/stator/server'
import OrgAudit from '../machines/org-audit.ts'
import OrgCustomers from '../machines/org-customers.ts'
import StaffMachine, { type StaffClaims } from '../machines/staff.ts'

// What happens between the back office's machines.

/**
 * Signing in. The sign-in route sets the session's claims and does nothing
 * else. The session's machine is told here, as the person the claims name,
 * and so is their organisation's log. The key is read from the claims, and a
 * session left with no claims is refused by `when`.
 */
export const signedIn = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  when: (_changed, { who }) => who.claims<StaffClaims>(),
  send: (_changed, _helpers, me) => [
    to(StaffMachine, { type: 'SIGNED_IN', ...me }),
    to(OrgAudit.at(me.org), { type: 'NOTED', who: me.name, what: 'signed in' }),
  ],
})

/**
 * One organisation's customers to the same organisation's log. The key is the
 * announcing instance's own, so no other organisation can be named.
 *
 * The database answers a write some time after the form was sent, so who
 * wrote it comes from the machine that took the form. The session's claims
 * are as they stand now, and are used only to put a name to that person.
 */
export const noteCustomerWrite = defineFlow({
  from: OrgCustomers,
  event: 'CUSTOMER_WRITTEN',
  peers: (who) => [OrgCustomers.at(who.key)],
  send: (wrote, { peers, who }) => {
    const row = peers.OrgCustomers?.customer(wrote.id)
    const seats = row ? ` (${row.seats} seats)` : ''
    const me = who.claims<StaffClaims>()
    return to(OrgAudit.at(who.key), {
      type: 'NOTED',
      who: me?.staffId === wrote.by ? me.name : `staff ${wrote.by}`,
      what: `${wrote.did} ${wrote.name}${seats}`,
    })
  },
})

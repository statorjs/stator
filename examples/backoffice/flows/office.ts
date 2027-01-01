import { defineFlow, endSessions, Sessions, to } from '@statorjs/stator/server'
import OrgAudit from '../machines/org-audit.ts'
import OrgCustomers from '../machines/org-customers.ts'
import OrgStaff from '../machines/org-staff.ts'
import StaffMachine from '../machines/staff.ts'

// What happens between the back office's machines.

/**
 * Signing in. The sign-in route sets the session's claims. The session's
 * machine is told here, as the person the claims name. A session left with
 * no claims is refused by `when`.
 */
export const signedIn = defineFlow({
  from: Sessions,
  event: 'claimsChanged',
  when: (_changed, { who }) => who.claims(),
  send: (_changed, _helpers, me) => to(StaffMachine, { type: 'SIGNED_IN', ...me }),
})

/**
 * One organisation's customers to the same organisation's log. The row was
 * written to the audit table with the change, and this shows it to whoever
 * has the log open. The key is the announcing instance's own, so no other
 * organisation can be named.
 */
export const noteCustomerWrite = defineFlow({
  from: OrgCustomers,
  event: 'CUSTOMER_WRITTEN',
  when: (wrote) => wrote.entry,
  send: (_wrote, { who }, entry) => to(OrgAudit.at(who.key), { type: 'NOTED', entry }),
})

/**
 * A suspended person's sessions carry claims that are no longer true, so
 * they are ended. The id is the one the database took, and the organisation
 * is the announcing instance's own key.
 */
export const endSuspended = defineFlow({
  from: OrgStaff,
  event: 'MEMBER_SUSPENDED',
  send: (gone, { who }) => endSessions({ staffId: gone.staffId, org: who.key }),
})

/** And the suspension is shown in the organisation's log. */
export const noteSuspension = defineFlow({
  from: OrgStaff,
  event: 'MEMBER_SUSPENDED',
  send: (gone, { who }) => to(OrgAudit.at(who.key), { type: 'NOTED', entry: gone.entry }),
})

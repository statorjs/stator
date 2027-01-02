import { defineFlow, endSessions, Sessions, to } from '@statorjs/stator/server'
import CustomerEditor from '../machines/customer-editor.ts'
import OrgAudit from '../machines/org-audit.ts'
import OrgCustomers from '../machines/org-customers.ts'
import OrgStaff from '../machines/org-staff.ts'
import StaffAdmin from '../machines/staff-admin.ts'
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
 * A form an admin's machine wrote. The organisation's list shows the row as
 * the database now has it, and its log shows the audit row written with it.
 * The organisation is the one the admin's own claims name, so no other can
 * be.
 */
export const customerWritten = defineFlow({
  from: CustomerEditor,
  event: 'CUSTOMER_WRITTEN',
  when: (_wrote, { who }) => who.claims()?.org,
  send: (wrote, _helpers, org) => [
    wrote.row
      ? to(OrgCustomers.at(org), { type: 'ROW_WRITTEN', row: wrote.row })
      : to(OrgCustomers.at(org), { type: 'ROW_REMOVED', id: wrote.id }),
    ...(wrote.entry ? [to(OrgAudit.at(org), { type: 'NOTED', entry: wrote.entry })] : []),
  ],
})

/** A row action the database took, for every open list. */
export const rowWritten = defineFlow({
  from: CustomerEditor,
  event: 'ROW_WRITTEN',
  when: (_wrote, { who }) => who.claims()?.org,
  send: (wrote, _helpers, org) => to(OrgCustomers.at(org), { type: 'ROW_WRITTEN', row: wrote.row }),
})

/** One it did not take. The list reads the table again. */
export const rowFailed = defineFlow({
  from: CustomerEditor,
  event: 'ROW_FAILED',
  when: (_failed, { who }) => who.claims()?.org,
  send: (_failed, _helpers, org) => to(OrgCustomers.at(org), { type: 'RELOAD' }),
})

/**
 * A suspension the database took. The suspended person's sessions carry
 * claims that are no longer true, so they are ended. The organisation's list
 * and its log show it. The id is the one the database took, and the
 * organisation is the one the admin's own claims name.
 */
export const memberSuspended = defineFlow({
  from: StaffAdmin,
  event: 'MEMBER_SUSPENDED',
  when: (_gone, { who }) => who.claims()?.org,
  send: (gone, _helpers, org) => [
    endSessions({ staffId: gone.staffId, org }),
    to(OrgStaff.at(org), { type: 'MEMBER_SUSPENDED', id: gone.staffId }),
    to(OrgAudit.at(org), { type: 'NOTED', entry: gone.entry }),
  ],
})

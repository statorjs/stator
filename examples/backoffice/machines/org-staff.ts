import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { type Member, orgMembers } from '../lib/staff.ts'
import { OrgId } from './org-customers.ts'
import type { StaffClaims } from './staff.ts'

/**
 * The people in one organisation, for its own staff to read. A copy of the
 * staff table: `load` fills it, and it is told of each suspension the
 * database has taken, which an admin's `StaffAdmin` machine made. No browser
 * sends to it.
 */
export default defineMachine({
  name: 'OrgStaff',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  events: events({ MEMBER_SUSPENDED: serverOnly<{ id: number }>() }),
  // The key is the organisation. One with nobody in it does not exist.
  load: async (org) => {
    const members = await orgMembers(org)
    return members.length > 0 ? { context: { members } } : undefined
  },
  context: { members: [] as Member[] },
  initial: 'ready',
  states: {
    ready: {
      on: {
        MEMBER_SUSPENDED: (ctx, ev) => {
          const member = ctx.members.find((m) => m.id === ev.id)
          if (member) member.suspended = true
        },
      },
    },
  },
  selectors: { members: (ctx) => ctx.members },
})

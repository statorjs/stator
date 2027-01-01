import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import type { Entry } from '../lib/audit.ts'
import { type Member, orgMembers, suspendMember } from '../lib/staff.ts'
import { OrgId } from './org-customers.ts'
import type { StaffClaims } from './staff.ts'

/** Where one admin's suspension stands, and who it is about. */
export type Write = { on: number; status: 'working' | 'refused' }

const OrgStaffEvents = events({
  /** Suspend one person. The id is the target's, never the sender's. */
  SUSPEND: browserAllowed(v.object({ id: v.pipe(v.number(), v.integer()) })),
  // What the database said, for the admin who asked.
  SUSPENDED: serverOnly<{ by: number; id: number; entry: Entry }>(),
  SUSPEND_REFUSED: serverOnly<{ by: number; id: number }>(),
})
type OrgStaffEvent = typeof OrgStaffEvents

/**
 * The people in one organisation, and the one thing an admin does to them
 * here: suspend someone.
 *
 * It shows the three places a permission is checked when the answer lives in
 * an async database. The guard reads the admin's role from the session's
 * claims and the target from what `load` read, which is fast and may be
 * stale. The write asks the staff table again in its own transaction, which
 * is the check that decides. And the person's sessions are ended when the
 * database has answered, not when the button was pressed.
 */
export default defineMachine({
  name: 'OrgStaff',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  events: OrgStaffEvents,
  refusals: {} as 'forbidden' | 'not-a-member',
  emits: {
    // The audit row is the one the database wrote with the suspension.
    MEMBER_SUSPENDED: {
      payload: (_ctx, ev: { id: number; entry: Entry }) => ({ staffId: ev.id, entry: ev.entry }),
    },
  },
  // The key is the organisation. One with nobody in it does not exist.
  load: async (org) => {
    const members = await orgMembers(org)
    return members.length > 0 ? { context: { members } } : undefined
  },
  context: {
    members: [] as Member[],
    /** A suspension under way or refused, by the admin who sent it. */
    writes: {} as Record<number, Write>,
  },
  initial: 'ready',
  states: {
    ready: {
      on: {
        SUSPEND: {
          when: (ctx, ev, { sender, refuse }) => {
            // Who is asking comes from the session, through `sender()`.
            const who = sender()
            if (who.system || who.claims?.role !== 'admin') return refuse('forbidden')
            if (ev.id === who.claims.staffId) return refuse('forbidden')
            // Who is named comes from the event, so it is checked against
            // what this organisation's instance loaded.
            const target = ctx.members.find((m) => m.id === ev.id)
            if (!target) return refuse('not-a-member')
            return !target.suspended && ctx.writes[who.claims.staffId]?.status !== 'working'
          },
          do: (ctx, ev, { sender }) => {
            const who = sender()
            if (who.system || !who.claims) return
            ctx.writes[who.claims.staffId] = { on: ev.id, status: 'working' }
          },
          effect: async (_ctx, ev, meta): Promise<OrgStaffEvent | null> => {
            const who = meta.sender()
            if (who.system || !who.claims) return null
            const by = who.claims.staffId
            try {
              const result = await suspendMember(meta.key, by, ev.id)
              return result.ok
                ? { type: 'SUSPENDED', by, id: ev.id, entry: result.entry }
                : { type: 'SUSPEND_REFUSED', by, id: ev.id }
            } catch {
              return { type: 'SUSPEND_REFUSED', by, id: ev.id }
            }
          },
        },
        SUSPENDED: {
          do: (ctx, ev) => {
            const member = ctx.members.find((m) => m.id === ev.id)
            if (member) member.suspended = true
            delete ctx.writes[ev.by]
          },
          // Announced here, once the row is written, and not on SUSPEND.
          emit: 'MEMBER_SUSPENDED',
        },
        SUSPEND_REFUSED: (ctx, ev) => {
          ctx.writes[ev.by] = { on: ev.id, status: 'refused' }
        },
      },
    },
  },
  selectors: {
    members: (ctx) => ctx.members,
    /** Where an admin's suspension of one person stands. */
    write:
      (ctx) =>
      (staffId: number, on: number): 'none' | 'working' | 'refused' => {
        const write = ctx.writes[staffId]
        return write?.on === on ? write.status : 'none'
      },
  },
})

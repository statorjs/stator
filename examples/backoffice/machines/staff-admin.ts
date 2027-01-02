import { browserAllowed, defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import * as v from 'valibot'
import type { Entry } from '../lib/audit.ts'
import { suspendMember } from '../lib/staff.ts'
import OrgStaff from './org-staff.ts'
import type { StaffClaims } from './staff.ts'

const StaffAdminEvents = events({
  /** Suspend one person. The id is the target's, never the sender's. */
  SUSPEND: browserAllowed(v.object({ id: v.pipe(v.number(), v.integer()) })),
  // What the database said.
  SUSPENDED: serverOnly<{ id: number; entry: Entry }>(),
  SUSPEND_REFUSED: serverOnly<Record<never, never>>(),
})
type StaffAdminEvent = typeof StaffAdminEvents

type StaffAdminContext = {
  /** The person being suspended while the database is asked. */
  asked: number | null
  /** The person whose suspension the database refused, if it did. */
  refused: number | null
}

const BUSY = 'A suspension is still being saved. Try again in a moment.'

/**
 * One admin's changes to their organisation's staff: suspending someone. A
 * session machine only an admin's session is handed, like `CustomerEditor`.
 *
 * It shows the three places a permission is checked when the answer lives in
 * an async database. `access` reads the role from the session's claims, and
 * the guard reads the target from the organisation's list, which are fast and
 * may be stale. The write asks the staff table again in its own transaction,
 * which is the check that decides. And the person's sessions are ended when
 * the database has answered, by a flow that hears `MEMBER_SUSPENDED`, not
 * when the button was pressed.
 */
export default defineMachine({
  name: 'StaffAdmin',
  lifecycle: 'session',
  access: (claims: StaffClaims | undefined) => claims?.role === 'admin',
  peers: (who) => [OrgStaff.at(who.claims<StaffClaims>()?.org)],
  events: StaffAdminEvents,
  refusals: {} as 'yourself' | 'not-a-member' | 'busy',
  emits: {
    // The audit row is the one the database wrote with the suspension.
    MEMBER_SUSPENDED: {
      payload: (_ctx: StaffAdminContext, ev: { id: number; entry: Entry }) => ({
        staffId: ev.id,
        entry: ev.entry,
      }),
    },
  },
  context: { asked: null, refused: null } as StaffAdminContext,
  initial: 'ready',
  states: {
    ready: {
      on: {
        SUSPEND: {
          when: (_ctx, ev, { claims, peers, refuse }) => {
            if (ev.id === claims()?.staffId) return refuse('yourself')
            // Who is named comes from the event, so it is checked against
            // this organisation's list.
            const target = peers.OrgStaff?.members.find((m) => m.id === ev.id)
            if (!target) return refuse('not-a-member')
            return !target.suspended
          },
          to: 'suspending',
          do: (ctx, ev) => {
            ctx.asked = ev.id
            ctx.refused = null
          },
        },
      },
    },
    suspending: {
      entry: async (ctx, meta): Promise<StaffAdminEvent | null> => {
        const me = meta.session?.claims<StaffClaims>()
        if (ctx.asked === null || !me) return null
        try {
          const result = await suspendMember(me.org, me.staffId, ctx.asked)
          return result.ok
            ? { type: 'SUSPENDED', id: ctx.asked, entry: result.entry }
            : { type: 'SUSPEND_REFUSED' }
        } catch {
          return { type: 'SUSPEND_REFUSED' }
        }
      },
      on: {
        SUSPEND: { when: (_ctx, _ev, { refuse }) => refuse('busy', { message: BUSY }) },
        SUSPENDED: {
          to: 'ready',
          do: (ctx) => {
            ctx.asked = null
          },
          // Announced here, once the row is written, and not on SUSPEND.
          emit: 'MEMBER_SUSPENDED',
        },
        SUSPEND_REFUSED: {
          to: 'ready',
          do: (ctx) => {
            ctx.refused = ctx.asked
            ctx.asked = null
          },
        },
      },
    },
  },
  selectors: {
    /** Where this admin's suspension of one person stands. */
    about: (ctx) => (id: number): 'none' | 'working' | 'refused' =>
      ctx.asked === id ? 'working' : ctx.refused === id ? 'refused' : 'none',
  },
})

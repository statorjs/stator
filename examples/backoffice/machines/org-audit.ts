import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { type Entry, LOG_SIZE, recentAudit } from '../lib/audit.ts'
import { OrgId } from './org-customers.ts'
import type { StaffClaims } from './staff.ts'

export type { Entry }

/**
 * What has happened in one organisation, newest first, for its own staff to
 * read.
 *
 * The log is the `audit` table. Each row there is written in the same
 * transaction as the change it records. This machine is the copy a page
 * reads: `load` fills it from the table, and it is told of each new row as
 * the row is written. Nothing is kept here that the table does not have, so
 * a restart or a deploy loses nothing.
 */
export default defineMachine({
  name: 'OrgAudit',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  load: async (org) => ({ context: { entries: await recentAudit(org) } }),
  // A row the database has written. Only the server knows of one.
  events: events({ NOTED: serverOnly<{ entry: Entry }>() }),
  context: { entries: [] as Entry[] },
  initial: 'open',
  states: {
    open: {
      on: {
        NOTED: (ctx, ev) => {
          // `load` may have read the row already, if it ran after the write.
          if (ctx.entries.some((e) => e.id === ev.entry.id)) return
          ctx.entries.unshift(ev.entry)
          ctx.entries.length = Math.min(ctx.entries.length, LOG_SIZE)
        },
      },
    },
  },
  selectors: { entries: (ctx) => ctx.entries },
})

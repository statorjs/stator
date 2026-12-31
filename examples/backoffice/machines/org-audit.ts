import { defineMachine, events, serverOnly } from '@statorjs/stator/machine'
import { OrgId } from './org-customers.ts'
import type { StaffClaims } from './staff.ts'

export type Entry = { at: number; who: string; what: string }

/**
 * What has happened in one organisation, newest first, for its own staff to
 * read. It records what it is told and decides nothing about anyone else.
 */
export default defineMachine({
  name: 'OrgAudit',
  lifecycle: 'shared',
  key: OrgId,
  access: (claims: StaffClaims | undefined, key: string) => claims?.org === key,
  persist: true,
  events: events({ NOTED: serverOnly<{ who: string; what: string }>() }),
  context: { entries: [] as Entry[] },
  initial: 'open',
  states: {
    open: {
      on: {
        NOTED: (ctx, ev) => {
          ctx.entries.unshift({ at: Date.now(), who: ev.who, what: ev.what })
          ctx.entries.length = Math.min(ctx.entries.length, 200)
        },
      },
    },
  },
  selectors: { entries: (ctx) => ctx.entries },
})

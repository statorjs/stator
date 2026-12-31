import { defineFlow, to } from '../../../../src/engine/flow.ts'
import Desk from '../machines/desk.ts'
import Inbox from '../machines/inbox.ts'
import Mirror from '../machines/mirror.ts'
import Roster from '../machines/roster.ts'

/** Each of these sends to a machine that refuses, with a reason of its own. */
export const copy = defineFlow({
  from: Inbox,
  event: 'delivered',
  send: () => to(Mirror, { type: 'COPY' }),
})

export const note = defineFlow({
  from: Desk,
  event: 'registered',
  send: () => to(Roster, { type: 'NOTE' }),
})

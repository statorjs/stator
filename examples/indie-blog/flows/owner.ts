import { defineFlow, to } from '@statorjs/stator/server'
import MentionsMachine from '../machines/mentions.ts'
import OutboxMachine from '../machines/outbox.ts'
import OwnerMachine from '../machines/owner.ts'

// The owner's session machine guards every one of these: it announces a
// decision only when the session is signed in as the owner. The shared
// machines take events from nowhere else, so a visitor has no road to them.

/** The owner let a mention through. */
export const approveMention = defineFlow({
  from: OwnerMachine,
  event: 'MENTION_APPROVED',
  send: (approved) => to(MentionsMachine, { type: 'APPROVE', ...approved }),
})

/** The owner turned a mention away. */
export const rejectMention = defineFlow({
  from: OwnerMachine,
  event: 'MENTION_REJECTED',
  send: (rejected) => to(MentionsMachine, { type: 'REJECT', ...rejected }),
})

/** A post was published that links somewhere, and that page is to be told. */
export const queueTarget = defineFlow({
  from: OwnerMachine,
  event: 'TARGET_QUEUED',
  send: (queued) => to(OutboxMachine, { type: 'QUEUE', ...queued }),
})

/** The owner asked for a send that failed to be tried again. */
export const retryTarget = defineFlow({
  from: OwnerMachine,
  event: 'TARGET_RETRIED',
  send: (retried) => to(OutboxMachine, { type: 'RETRY', ...retried }),
})

import { defineFlow, to } from '@statorjs/stator/server'
import MentionsMachine from '../machines/mentions.ts'
import ReceiverMachine from '../machines/receiver.ts'

/** Another site said it links here. The receiver checked the shape of what
 *  it sent, and the mentions machine goes and verifies the link is real. */
export const receiveMention = defineFlow({
  from: ReceiverMachine,
  event: 'MENTION_RECEIVED',
  send: (received) => to(MentionsMachine, { type: 'RECEIVE', ...received }),
})

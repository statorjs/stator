import { defineFlow, to } from '@statorjs/stator/server'
import PollsMachine from '../machines/polls.ts'
import VoterMachine from '../machines/voter.ts'

// A browser sends to its own VoterMachine and to nothing else. These flows
// are the only road from there to the polls everybody shares.

/** A poll one visitor made is added to the polls everybody sees. */
export const createPoll = defineFlow({
  from: VoterMachine,
  event: 'POLL_CREATED',
  send: (created) => to(PollsMachine, { type: 'CREATE_POLL', ...created }),
})

/** A vote is counted for the session that cast it. The session is named by
 *  its reference, which the framework supplies and a browser cannot: it is
 *  what makes one vote per session a rule the polls can keep. */
export const recordVote = defineFlow({
  from: VoterMachine,
  event: 'VOTED',
  when: (_voted, { who }) => who.session,
  send: (voted, _helpers, session) => to(PollsMachine, { type: 'RECORD_VOTE', ...voted, session }),
})

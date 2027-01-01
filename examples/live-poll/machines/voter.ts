import { browserAllowed, defineMachine, events } from '@statorjs/stator/machine'
import * as v from 'valibot'

type VoterContext = {
  /** Polls this session has voted in, mapped to the chosen option's id. For
   *  display: the rule that refuses a second vote is PollsMachine's. */
  votedIn: Record<string, string>
}

/**
 * The session's side of the polls: the gateway a browser's events pass
 * through on their way to the shared PollsMachine. Each handler emits, and
 * a flow carries what was announced to PollsMachine. The schemas in `events()` are checked before a
 * guard runs, so a handler reads a payload of the declared shape.
 */
export default defineMachine({
  name: 'VoterMachine',
  lifecycle: 'session',
  events: events({
    CREATE_POLL: browserAllowed(v.object({ question: v.string(), options: v.array(v.string()) })),
    VOTE: browserAllowed(v.object({ pollId: v.string(), optionId: v.string() })),
  }),
  emits: {
    POLL_CREATED: {
      payload: (_ctx: VoterContext, ev: { question: string; options: string[] }) => ({
        question: ev.question,
        options: ev.options,
      }),
    },
    VOTED: {
      payload: (_ctx: VoterContext, ev: { pollId: string; optionId: string }) => ({
        pollId: ev.pollId,
        optionId: ev.optionId,
      }),
    },
  },
  context: { votedIn: {} } as VoterContext,
  initial: 'idle',
  states: {
    idle: {
      on: {
        CREATE_POLL: { emit: 'POLL_CREATED' },
        VOTE: {
          // A refused event emits nothing and reports `committed: false`.
          when: (ctx, ev) => !Object.hasOwn(ctx.votedIn, ev.pollId),
          do: (ctx, ev) => {
            ctx.votedIn[ev.pollId] = ev.optionId
          },
          emit: 'VOTED',
        },
      },
    },
  },
  selectors: {
    votedFor: (ctx) => (pollId: string): string | null => ctx.votedIn[pollId] ?? null,
  },
})

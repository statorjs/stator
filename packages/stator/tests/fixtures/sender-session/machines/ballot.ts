import {
  browserAllowed,
  defineMachine,
  events,
  type SessionRef,
  serverOnly,
} from '../../../../src/engine/index.ts'

/** One vote for each visitor, told apart by the session that sent the event. */
export default defineMachine({
  name: 'Ballot',
  lifecycle: 'shared',
  access: () => true,
  events: events({
    VOTE: browserAllowed(),
    NOTED: serverOnly(),
  }),
  refusals: {} as 'no-session' | 'voted',
  context: { voted: [] as SessionRef[], noted: [] as Array<SessionRef | undefined> },
  initial: 'open',
  states: {
    open: {
      on: {
        VOTE: {
          when: (ctx, _ev, { sender, refuse }) => {
            const from = sender()
            if (from.system || from.session === undefined) return refuse('no-session')
            return !ctx.voted.includes(from.session) || refuse('voted')
          },
          do: (ctx, _ev, { sender }) => {
            const from = sender()
            if (!from.system && from.session) ctx.voted.push(from.session)
          },
        },
        NOTED: {
          do: (ctx, _ev, { sender }) => {
            const from = sender()
            ctx.noted.push(from.system ? undefined : from.session)
          },
        },
      },
    },
  },
  selectors: {
    votes: (ctx) => ctx.voted.length,
    /** Whether this visitor has voted, for the page they are looking at. */
    hasVoted: (ctx) => (session: SessionRef | undefined) =>
      session !== undefined && ctx.voted.includes(session),
    voted: (ctx) => ctx.voted,
    noted: (ctx) => ctx.noted,
  },
})

import {
  browserAllowed,
  defineMachine,
  events,
  type SessionRef,
  serverOnly,
} from '@statorjs/stator/machine'
import * as v from 'valibot'

export type PollOption = {
  id: string
  text: string
  count: number
}

export type Poll = {
  id: string
  question: string
  options: PollOption[]
  createdAt: number
  /** The option each session voted for, by the session's reference. One
   *  vote for each session. */
  voterSessions: Record<SessionRef, string>
}

type PollsContext = { polls: Record<string, Poll> }

// A vote comes straight from the page. Who cast it is not in the payload:
// the guard reads the session the event came from, which the framework
// supplies and a browser cannot. A poll is made by the form on /new, whose
// route sends CREATE_POLL, so no browser sends that one.
const PollsEvents = events({
  CREATE_POLL: serverOnly<{ question: string; options: string[] }>(),
  VOTE: browserAllowed(v.object({ pollId: v.string(), optionId: v.string() })),
})

const genId = (length: number): string =>
  Math.random()
    .toString(36)
    .slice(2, 2 + length)

/** The schema vouches for the shape, strings in a list. What a poll accepts
 *  as an option is this machine's rule. */
const cleanOptions = (raw: string[]): string[] =>
  raw
    .map((o) => o.trim().slice(0, 100))
    .filter((text) => text.length > 0)
    .slice(0, 6)

const votesIn = (poll: Poll): number => poll.options.reduce((sum, o) => sum + o.count, 0)

export default defineMachine({
  name: 'PollsMachine',
  lifecycle: 'shared',
  // Polls and their results are public.
  access: () => true,
  // Polls outlive a restart when the app has a durable app store
  // (stator.config.ts); without one this is in memory, like everything else.
  persist: true,
  events: PollsEvents,
  context: { polls: {} } as PollsContext,
  initial: 'ready',
  states: {
    ready: {
      on: {
        CREATE_POLL: {
          when: (_ctx, ev) =>
            ev.question.trim().length > 0 && cleanOptions(ev.options).length >= 2,
          do: (ctx, ev) => {
            let id = genId(8)
            while (ctx.polls[id]) id = genId(8)
            ctx.polls[id] = {
              id,
              question: ev.question.trim().slice(0, 200),
              options: cleanOptions(ev.options).map((text) => ({ id: genId(4), text, count: 0 })),
              createdAt: Date.now(),
              voterSessions: {},
            }
          },
        },
        VOTE: {
          // The rule this app exists to show: one vote per session per poll.
          // A refused event changes nothing, so nothing is pushed to anyone.
          when: (ctx, ev, { sender }) => {
            const from = sender()
            const poll = ctx.polls[ev.pollId]
            return (
              !from.system &&
              from.session !== undefined &&
              !!poll &&
              !Object.hasOwn(poll.voterSessions, from.session) &&
              poll.options.some((o) => o.id === ev.optionId)
            )
          },
          do: (ctx, ev, { sender }) => {
            const from = sender()
            if (from.system || from.session === undefined) return
            const poll = ctx.polls[ev.pollId]!
            poll.options.find((o) => o.id === ev.optionId)!.count += 1
            poll.voterSessions[from.session] = ev.optionId
          },
        },
      },
    },
  },
  // Selectors shape what a page needs, and nothing more: no page is handed
  // `voterSessions`, and a list that shows no counts is not re-rendered by a
  // vote.
  selectors: {
    /** A poll's question and options, without who voted. */
    byId:
      (ctx) =>
      (id: string): Omit<Poll, 'voterSessions'> | undefined => {
        const poll = ctx.polls[id]
        if (!poll) return undefined
        const { voterSessions: _, ...shown } = poll
        return shown
      },
    /** The option a session voted for in a poll, or null. A page passes its
     *  own viewer, `Stator.request.session`. */
    votedFor:
      (ctx) =>
      (id: string, session: SessionRef | undefined): string | null =>
        (session && ctx.polls[id]?.voterSessions[session]) ?? null,
    totalCount: (ctx) => Object.keys(ctx.polls).length,
    /** The home page's rows, newest first. */
    summaries: (ctx) =>
      Object.values(ctx.polls)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((p) => ({ id: p.id, question: p.question, options: p.options.length, votes: votesIn(p) })),
    /** The ballot: what can be chosen. It does not change as votes arrive. */
    choices: (ctx) => (id: string) =>
      (ctx.polls[id]?.options ?? []).map((o) => ({ id: o.id, text: o.text })),
    /** The results: each option with its count and its share of the vote. */
    results: (ctx) => (id: string) => {
      const poll = ctx.polls[id]
      if (!poll) return []
      const total = votesIn(poll)
      return poll.options.map((o) => ({
        ...o,
        pct: total === 0 ? '0.0' : ((o.count / total) * 100).toFixed(1),
      }))
    },
    votes: (ctx) => (id: string) => {
      const poll = ctx.polls[id]
      return poll ? votesIn(poll) : 0
    },
  },
})

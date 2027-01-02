import {
  browserAllowed,
  defineMachine,
  events,
  type Sender,
  type SessionRef,
  serverOnly,
} from '@statorjs/stator/machine'
import * as v from 'valibot'
import { findRoom, type RoomRecord, saveRoom } from '../lib/rooms.ts'

type RoomContext = RoomRecord & {
  /** Who has the page open right now. Held in memory and never saved. */
  here: Record<string, 'here' | 'asleep'>
}

const RoomEvents = events({
  // What a visitor does, sent by the room's own page.
  GIVE_NAME: browserAllowed(
    v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)) }),
  ),
  PROPOSE: browserAllowed(
    v.object({ text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)) }),
  ),
  VOTE: browserAllowed(v.object({ option: v.string() })),
  END_VOTE: browserAllowed(),
  // Sent by the route that made the room, for the visitor who made it.
  SET_HOST: serverOnly(),
  // Sent by the flows that hear a page open and close.
  ARRIVE: serverOnly(),
  LEAVE: serverOnly<{ asleep: boolean }>(),
})
type RoomEvent = typeof RoomEvents

/**
 * The session an event came from. No payload says who a visitor is: the
 * framework does, with a reference that is not the session's id.
 */
const from = (sender: () => Sender): SessionRef | undefined => {
  const who = sender()
  return who.system ? undefined : who.session
}

/** Write what must outlast the instance. Everything but `here`. */
const save = async (
  ctx: RoomContext,
  _ev: unknown,
  meta: { key: string },
): Promise<RoomEvent | null> => {
  const { here: _here, ...record } = ctx
  await saveRoom(meta.key, record)
  return null
}

const tally = (ctx: RoomContext) => {
  const cast = Object.keys(ctx.votes).length
  return ctx.options.map((text) => {
    const votes = Object.values(ctx.votes).filter((option) => option === text).length
    return { text, votes, share: cast === 0 ? 0 : Math.round((votes / cast) * 100) }
  })
}

type Helpers = { sender: () => Sender }

// Arriving, leaving and giving a name are handled the same way whether the
// vote is open or closed.
const presence = {
  ARRIVE: {
    when: (_ctx: RoomContext, _ev: unknown, { sender }: Helpers) => from(sender) !== undefined,
    do: (ctx: RoomContext, _ev: unknown, { sender }: Helpers) => {
      ctx.here[from(sender)!] = 'here'
    },
    emit: 'SEAT_CHANGED',
  },
  LEAVE: (ctx: RoomContext, ev: { asleep: boolean }, { sender }: Helpers) => {
    const session = from(sender)
    if (!session) return
    if (ev.asleep) ctx.here[session] = 'asleep'
    else delete ctx.here[session]
  },
  GIVE_NAME: {
    when: (_ctx: RoomContext, _ev: unknown, { sender }: Helpers) => from(sender) !== undefined,
    do: (ctx: RoomContext, ev: { name: string }, { sender }: Helpers) => {
      const session = from(sender)!
      const seat = ctx.people[session]?.seat ?? Object.keys(ctx.people).length + 1
      ctx.people[session] = { seat, name: ev.name }
    },
    emit: 'SEAT_CHANGED',
    effect: save,
  },
} as const

export default defineMachine({
  name: 'Room',
  lifecycle: 'shared',
  key: v.pipe(v.string(), v.regex(/^[a-f0-9]{32}$/)),
  // Anyone with the link may enter. `load` decides which rooms exist.
  access: () => true,
  load: async (id) => {
    const record = await findRoom(id)
    if (!record) return undefined
    return { state: record.closed ? 'closed' : 'open', context: record }
  },
  events: RoomEvents,
  refusals: {} as 'no-name' | 'voted' | 'not-the-host',
  // Something the room holds about one visitor changed. A flow tells them.
  emits: { SEAT_CHANGED: null },
  context: {
    title: '',
    closed: false,
    host: null,
    options: [],
    people: {},
    votes: {},
    here: {},
  } as RoomContext,
  initial: 'open',
  states: {
    open: {
      on: {
        ...presence,
        SET_HOST: {
          when: (ctx, _ev, { sender }) => ctx.host === null && from(sender) !== undefined,
          do: (ctx, _ev, { sender }) => {
            ctx.host = from(sender)!
          },
          emit: 'SEAT_CHANGED',
          effect: save,
        },
        PROPOSE: {
          // Only someone who gave a name proposes, and nothing is proposed twice.
          when: (ctx, ev, { sender, refuse }) => {
            const session = from(sender)
            if (!session || ctx.people[session] === undefined) return refuse('no-name')
            return ctx.options.length < 12 && !ctx.options.includes(ev.text)
          },
          do: (ctx, ev) => {
            ctx.options.push(ev.text)
          },
          effect: save,
        },
        VOTE: {
          // One vote for each visitor: the room holds each vote under the
          // reference of the session that cast it.
          when: (ctx, ev, { sender, refuse }) => {
            const session = from(sender)
            if (!session || ctx.people[session] === undefined) return refuse('no-name')
            if (ctx.votes[session] !== undefined) return refuse('voted')
            return ctx.options.includes(ev.option)
          },
          do: (ctx, ev, { sender }) => {
            ctx.votes[from(sender)!] = ev.option
          },
          emit: 'SEAT_CHANGED',
          effect: save,
        },
        END_VOTE: {
          // Only the visitor who made the room ends the vote.
          when: (ctx, _ev, { sender, refuse }) =>
            (ctx.host !== null && from(sender) === ctx.host) || refuse('not-the-host'),
          to: 'closed',
          do: (ctx) => {
            ctx.closed = true
          },
          effect: save,
        },
      },
    },
    // Not `final`: the link goes on showing the winner and who is here.
    closed: { on: presence },
  },
  // No selector hands a page a session's reference. A visitor is shown by
  // seat number, and `seatOf` is asked by a flow, which has the reference.
  selectors: {
    title: (ctx) => ctx.title,
    closed: (ctx) => ctx.closed,
    tally: (ctx) => tally(ctx),
    cast: (ctx) => Object.keys(ctx.votes).length,
    winner: (ctx) =>
      tally(ctx).reduce<{ text: string; votes: number } | null>(
        (best, option) => (best === null || option.votes > best.votes ? option : best),
        null,
      ),
    present: (ctx) =>
      Object.entries(ctx.here)
        .flatMap(([session, status]) => {
          const person = ctx.people[session]
          return person ? [{ ...person, asleep: status === 'asleep' }] : []
        })
        .sort((a, b) => a.seat - b.seat),
    unnamed: (ctx) => Object.keys(ctx.here).filter((session) => !ctx.people[session]).length,
    seatOf: (ctx) => (session: SessionRef) => ({
      name: ctx.people[session]?.name ?? null,
      vote: ctx.votes[session] ?? null,
      host: ctx.host === session,
    }),
  },
})

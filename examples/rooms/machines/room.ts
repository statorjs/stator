import {
  browserAllowed,
  defineMachine,
  events,
  type Sender,
  type SessionRef,
  serverOnly,
} from '@statorjs/stator/machine'
import * as v from 'valibot'
import { nameFor } from '../lib/names.ts'
import { presetOf } from '../lib/presets.ts'
import { findRoom, type RoomRecord, saveRoom } from '../lib/rooms.ts'

type RoomContext = RoomRecord & {
  question: string
  options: readonly string[]
  /** Who has the page open right now. Held in memory and never saved. */
  here: Record<string, 'here' | 'asleep'>
}

const RoomEvents = events({
  // What a visitor does, sent by the room's own page.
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

/** Write what must outlast the instance: the record, and nothing derived. */
const save = async (
  ctx: RoomContext,
  _ev: unknown,
  meta: { key: string },
): Promise<RoomEvent | null> => {
  const { here: _here, question: _question, options: _options, ...record } = ctx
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

// Arriving and leaving are handled the same way whether the poll is open or
// closed.
const presence = {
  ARRIVE: {
    when: (_ctx: RoomContext, _ev: unknown, { sender }: Helpers) => from(sender) !== undefined,
    do: (ctx: RoomContext, _ev: unknown, { sender }: Helpers) => {
      const session = from(sender)!
      ctx.here[session] = 'here'
      // A visitor is not asked for a name. The room gives them one the first
      // time they arrive, and keeps it.
      if (!ctx.people[session]) {
        const taken = new Set(Object.values(ctx.people).map((person) => person.name))
        ctx.people[session] = {
          seat: Object.keys(ctx.people).length + 1,
          name: nameFor(session, taken),
        }
      }
    },
    emit: 'SEAT_CHANGED',
    effect: save,
  },
  LEAVE: (ctx: RoomContext, ev: { asleep: boolean }, { sender }: Helpers) => {
    const session = from(sender)
    if (!session) return
    if (ev.asleep) ctx.here[session] = 'asleep'
    else delete ctx.here[session]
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
    const preset = record && presetOf(record.preset)
    if (!record || !preset) return undefined
    return {
      state: record.closed ? 'closed' : 'open',
      context: { ...record, question: preset.question, options: preset.options },
    }
  },
  events: RoomEvents,
  refusals: {} as 'not-here' | 'voted' | 'not-the-host',
  // Something the room holds about one visitor changed. A flow tells them.
  emits: { SEAT_CHANGED: null },
  context: {
    preset: '',
    createdAt: 0,
    question: '',
    options: [],
    closed: false,
    host: null,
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
        VOTE: {
          // One vote for each visitor: the room holds each vote under the
          // reference of the session that cast it.
          when: (ctx, ev, { sender, refuse }) => {
            const session = from(sender)
            if (!session || ctx.people[session] === undefined) return refuse('not-here')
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
          // Only the visitor who made the room closes the poll.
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
    // Not `final`: the link goes on showing the result and who is here.
    closed: { on: presence },
  },
  // No selector hands a page a session's reference. A visitor is shown by
  // seat number, and `seatOf` is asked by a flow, which has the reference.
  selectors: {
    question: (ctx) => ctx.question,
    closed: (ctx) => ctx.closed,
    tally: (ctx) => tally(ctx),
    cast: (ctx) => Object.keys(ctx.votes).length,
    winner: (ctx) =>
      tally(ctx).reduce<{ text: string; votes: number } | null>(
        (best, option) => (option.votes > (best?.votes ?? 0) ? option : best),
        null,
      ),
    present: (ctx) =>
      Object.entries(ctx.here)
        .flatMap(([session, status]) => {
          const person = ctx.people[session]
          return person ? [{ ...person, asleep: status === 'asleep' }] : []
        })
        .sort((a, b) => a.seat - b.seat),
    seatOf: (ctx) => (session: SessionRef) => ({
      name: ctx.people[session]?.name ?? null,
      vote: ctx.votes[session] ?? null,
      host: ctx.host === session,
    }),
  },
})

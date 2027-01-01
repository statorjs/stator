---
title: A room, and who is in it
description: "A link you share opens a room with its own state, a list of who is here, one vote for each visitor and a host who can close it, with nobody signed in."
sidebar:
  order: 6.5
---

The tutorial ends with one shared machine that everybody sees. The next app has rooms. Someone picks a question, gets a link and shares it. Everyone who opens the link is given a name, votes once and sees who else is here. The one who started the poll closes it, and every open page shows the answer. Nobody signs in.

The shape of the answer:

- **The room is a [shared machine with a key](/guides/shared-machines/#an-instance-per-key).** `Room.at(id)` is one room, and `load` answers only for a room that was made.
- **The page sends to the room, and the room reads who from [`sender().session`](/reference/machine/#reading-who-sent-the-event).** No payload says who a visitor is.
- **The room's guards decide.** One vote for each visitor and a host-only closing compare that reference with what the room holds.
- **Who is here comes from the `Sessions` source**, and the room holds the list in memory.
- **What a visitor's own page shows about them** is a copy in their session machine, which a [flow](/guides/flows/) keeps.
- **What must outlast a deploy is a row in a table.**

The code is the [`rooms` example](https://github.com/statorjs/stator/tree/main/examples/rooms).

## Nothing a visitor types is shown to anyone

A room anyone can open is a room anyone can write in. This one has no free text. A room asks one of a few ready-made questions, and a visitor is given a name and not asked for one:

```ts title="lib/presets.ts"
export type Preset = { id: string; question: string; options: readonly string[] }

export const PRESETS: readonly Preset[] = [
  {
    id: 'friday',
    question: 'What are we doing on Friday?',
    options: ['Bowling', 'Karaoke', 'Board games', 'Staying in'],
  },
  // … three more
]
```

The route that makes a room takes the id of one of these, checked against the list, and a vote has to be one of the question's own options. That is a choice for an app that strangers share. A room among people who know each other can take a title and a name as any form does, with a schema on the event.

## The table

The room's record is everything worth keeping. In the example, `lib/rooms.ts` is a JSON file standing in for a database table:

```ts title="lib/rooms.ts"
/** What a room must still hold after a deploy. */
export type RoomRecord = {
  /** Which of the ready-made questions the room asks. */
  preset: string
  /** When it was made, in epoch milliseconds. */
  createdAt: number
  closed: boolean
  /** The visitor who made the room. */
  host: SessionRef | null
  /** Each visitor who has been here, by the reference of their session. */
  people: Record<string, { seat: number; name: string }>
  /** Each visitor's one vote: the option they chose. */
  votes: Record<string, string>
}
```

`createRoom(preset)` answers the room's id, `findRoom(id)` answers the record or `undefined`, and `saveRoom(id, record)` writes it. The id is 16 random bytes in hex, because the link is all a visitor needs. A room is forgotten a day after it was made.

## The room is a machine with a key

```ts title="machines/room.ts"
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
```

The rest of the definition follows below, piece by piece.

:::danger[`load` is the guard on which rooms exist]
`access: () => true` lets in anyone, and the key is whatever a visitor types into the URL. `load` looks the id up in the table and answers `undefined` for the rest. That makes a made-up id a page that is not found, and an event sent to it is refused. Without the check every invented id would start a room.
:::

`load` also turns the row into a state, so a closed room comes back `closed`, and it fills in the question and its options from the ready-made list.

Every event says who sends it. Two are `browserAllowed`, because the room's page sends them. Three are `serverOnly`: a visitor must not be able to make themself the host, or say that somebody arrived or left.

## Who a visitor is, without signing in

**An id in the payload is whatever the browser chose to send, so it never says who a visitor is.** These visitors have no claims either. What names them is their session. `sender()` says who sent an event, and for a person it carries `session`: a `SessionRef` the framework supplies.

```ts title="machines/room.ts"
/**
 * The session an event came from. No payload says who a visitor is: the
 * framework does, with a reference that is not the session's id.
 */
const from = (sender: () => Sender): SessionRef | undefined => {
  const who = sender()
  return who.system ? undefined : who.session
}
```

- **It is not the session's id.** The id in the cookie is the session's credential: whoever holds it is that visitor. So no app code is handed it. The reference is a label that proves nothing, so it is safe to write in a table.
- **It stays the same for as long as the session's state is kept**, through every change of the cookie's id.
- **No browser can supply it.** None of the room's events has a field for one.
- **Which room is the page's to say.** `Room.at(request.params.id)` names it, and an event from that page reaches that room and no other. Naming a room is what holding the link allows. What the visitor may do there is the room's to say.

## The guards on the room decide

```ts title="machines/room.ts"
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
```

**These guards are the only thing that stops a second vote or a guest closing the poll.** The page hides the buttons, and anyone can post `VOTE` or `END_VOTE` by hand. `browserAllowed` says a browser may send the event. It does not say which visitor may, and the guard is where that is decided. A guard that refuses by name answers the page that asked, with a 422 and the code.

Each transition that changes the record writes it from an [effect](/guides/effects/), with `meta.key` as the room's id:

```ts title="machines/room.ts"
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
```

## Making a room

The room does not exist until its row does. So a command route writes the row, then tells the room who made it:

```ts title="routes/rooms.ts"
export const POST = defineApiRoute({
  // The question is picked from a list. Nothing a visitor types is kept.
  body: v.object({ preset: v.picklist(PRESET_IDS) }),
  handler: async (request, { dispatch }) => {
    const id = await createRoom(request.body.preset)
    await dispatch(Room.at(id), { type: 'SET_HOST' })
    return { directives: [{ type: 'navigate', to: `/r/${id}` }] }
  },
})
```

A route's `dispatch` sends the event for the person behind the request, so the room reads the maker's session from `sender()` as it does for a page's event. The guard takes the first host and no other:

```ts title="machines/room.ts"
SET_HOST: {
  when: (ctx, _ev, { sender }) => ctx.host === null && from(sender) !== undefined,
  do: (ctx, _ev, { sender }) => {
    ctx.host = from(sender)!
  },
  emit: 'SEAT_CHANGED',
  effect: save,
},
```

**`SET_HOST` is `serverOnly`.** Only this route sends it, for a room it made a moment before. Marked `browserAllowed`, the first visitor to post it to a room with no host would own the room.

## Who is here

`Sessions` announces `connected` when a session opens a live page and `disconnected` when its last connection to that page goes. Both are announced for every live page in the app, so `when` picks out a room's page:

```ts title="flows/room.ts"
export const arrive = defineFlow({
  from: Sessions,
  event: 'connected',
  when: (page) => roomOf(page),
  send: (_page, _helpers, room) => to(Room.at(room), { type: 'ARRIVE' }),
})

export const leave = defineFlow({
  from: Sessions,
  event: 'disconnected',
  when: (page) => roomOf(page),
  send: (page, _helpers, room) =>
    to(Room.at(room), { type: 'LEAVE', asleep: page.reason === 'asleep' }),
})

/** The facts are announced for every live page. Answer for a room's page only. */
function roomOf(page: { route: string; params: Record<string, string> }): string | undefined {
  return page.route === '/r/:id' ? page.params.id : undefined
}
```

An event a flow sends is sent for the session its fact was about, so `sender().session` in the room is the visitor who arrived or left. The room handles both the same way whether the poll is open or closed, and the first time a visitor arrives it gives them a name:

```ts title="machines/room.ts"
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
```

`nameFor` picks an adjective and an animal from the reference, so "Brisk Otter" is the same visitor each time, and moves along if the name is taken in this room. The name is kept in the record with the visitor's seat.

`asleep` is a hidden tab and `offline` is anything else, such as a closed tab. Someone asleep stays on the list and the page dims the name. Someone offline comes off it. Three rules hold:

- **It is never persisted.** The machine has `load` and no `persist`, and `save` leaves `here` out.
- **A restart refills it.** A restart drops every connection and announces nothing. Each open page reconnects and is announced as `connected` again.
- **It is this process's alone**, like every live connection.

[Who is on a page](/guides/flows/#who-is-on-a-page) has the timing. A hidden tab is announced as asleep when the browser lets its connection go, which is some seconds after the tab is hidden.

## The page, and what it shows a visitor about themself

A page is never given a session's reference, so it cannot pick its own visitor out of the room. It cannot ask which name is this visitor's, whether they have voted or whether they are the host. The room tells the visitor instead. It announces `SEAT_CHANGED` when what it holds about a visitor changes, and a flow hands that visitor's part to their own session machine:

```ts title="flows/room.ts"
export const seat = defineFlow({
  from: Room,
  event: 'SEAT_CHANGED',
  peers: (who) => [Room.at(who.key)],
  when: (_changed, { who }) => who.session,
  send: (_changed, { peers, who }, session: SessionRef) => {
    const seat = peers.Room?.seatOf(session)
    return seat ? to(Visitor, { type: 'SEATED', room: who.key, ...seat }) : null
  },
})
```

```ts title="machines/room.ts"
seatOf: (ctx) => (session: SessionRef) => ({
  name: ctx.people[session]?.name ?? null,
  vote: ctx.votes[session] ?? null,
  host: ctx.host === session,
}),
```

The flow has the reference and the selector takes one, so the reference never reaches a template. A flow reaches a session machine in the session the fact came from, and in no other. `ARRIVE` announces `SEAT_CHANGED` too, so a visitor whose session machine started over after a deploy is told again when their page connects.

The session machine is only that copy. A browser sends it nothing:

```ts title="machines/visitor.ts"
export default defineMachine({
  name: 'Visitor',
  lifecycle: 'session',
  events: events({
    // Sent by a flow: what the room holds about this visitor.
    SEATED: serverOnly<{ room: string } & Seat>(),
  }),
  context: { seats: {} } as VisitorContext,
  initial: 'ready',
  states: {
    ready: {
      on: {
        SEATED: (ctx, ev) => {
          ctx.seats[ev.room] = { name: ev.name, vote: ev.vote, host: ev.host }
        },
      },
    },
  },
  selectors: {
    seat: (ctx) => (room: string): Seat => ctx.seats[room] ?? { name: null, vote: null, host: false },
  },
})
```

The page names its room from the URL and reads both machines. Its top says who the visitor is:

```astro title="routes/r/[id].stator"
---
// @stator live
import Room from '../../machines/room.ts'
import Visitor from '../../machines/visitor.ts'
import Layout from '../../templates/layout.stator'

const [room, visitor] = Stator.machines((request) => [Room.at(request.params.id), Visitor])
const id = Stator.request.params.id ?? ''
const link = Stator.request.url.split('?')[0]
---
<Layout>
  <header class="page-header">
    <p class="eyebrow">{read(room, (r) => (r.closed ? 'Poll closed' : 'Poll open'))}</p>
    <h1>{read(room, (r) => r.question)}</h1>
    <p class="page-lede">
      You are <strong>{read(visitor, (v) => v.seat(id).name ?? 'joining…')}</strong>
      {when(read(visitor, (v) => v.seat(id).host), () => (
        <span class="badge">You started this poll</span>
      ))}
    </p>
  </header>
```

The options send to the room, with `room.send({ type: 'VOTE', option })`. What only the host may do sits in its own panel, apart from what everyone does:

```astro title="routes/r/[id].stator"
{when(read([room, visitor], (r, v) => !r.closed && v.seat(id).host), () => (
  <section class="card host">
    <h2>You started this poll</h2>
    <p>Closing it stops the voting for everyone and shows the answer.</p>
    <button class="btn btn-danger" on:click={() => room.send({ type: 'END_VOTE' })}>Close the poll</button>
  </section>
))}
```

## Closing it

The host closes the poll, the room moves to `closed`, and every open page is patched to show the answer.

```ts title="machines/room.ts"
// Not `final`: the link goes on showing the result and who is here.
closed: { on: presence },
```

**`closed` is an ordinary state, and not `final: true`.** A [final state](/guides/shared-machines/#an-instance-that-is-finished) takes no more events, and the next reach of its key starts another instance. Run with `final: true`, this room froze its list when it closed: someone who opened the link later was never shown, and someone who left never came off. Keep `final` for a key that should start afresh.

## What lives where

| What | Where | Why |
| --- | --- | --- |
| which question, the votes, the names and the host | the rooms table | losing them is an incident |
| who is here | the room's context, in memory | it is true of this process and this minute |
| what the room holds about me | the visitor's session machine | a copy for display, refilled by `SEATED` |

`persist: true` alone is not enough for the votes. A saved snapshot is [discarded when the machine's code changes](/guides/persistence/#what-survives-a-deploy), so a deploy that touches `room.ts` would empty every room.

## What to watch for

- **The host is a session, not a person.** A host whose session expires, or who opens the link on another device, is a stranger to the room. `sessions.ttlSeconds` sets how long a session is kept.
- **The page's copy is not the rule.** After a deploy that changes `visitor.ts`, the first render does not know the visitor until `SEATED` arrives. The room still holds the name and the vote, and its guards go by what it holds.
- **`save` writes the whole record.** In a database, write one row for each vote, so two writes that finish out of order cannot undo each other.
- **A session that ends with the page open comes off the list.** `Sessions` announces `disconnected` for each page it had open, with the reason `offline`, and then `ended`. The same flow that hears a closed tab hears it.

## When not to reach for this

- **Visitors are signed in.** Let `access` read the claims, keep votes by the account's id, and guard on `sender().claims`. An account is the same person on every device, which a session is not.
- **Everybody sees one thing.** That is a shared machine with no key, as the `live-poll` example keeps its polls.

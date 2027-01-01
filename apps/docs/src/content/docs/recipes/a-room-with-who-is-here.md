---
title: A room, and who is in it
description: "A link you share opens a room with its own state, a list of who is here, one vote for each visitor and a host who can end it, with nobody signed in."
sidebar:
  order: 6.5
---

The tutorial ends with one shared machine that everybody sees. The next app has rooms. Friends are deciding what to do on Friday: one makes a room and shares the link, and everyone who opens it gives a name, proposes options, votes once and sees who else is here. The one who made the room ends the vote, and every open page shows the winner. Nobody signs in.

The shape of the answer:

- **The room is a [shared machine with a key](/guides/shared-machines/#an-instance-per-key).** `Room.at(id)` is one room, and `load` answers only for a room that was made.
- **A browser sends the room nothing.** Each visitor's events go to their own session machine, and a [flow](/guides/flows/) carries them to the room with `who.session`.
- **The room's guards decide.** One vote for each visitor and a host-only ending compare that reference with what the room holds.
- **Who is here comes from the `Sessions` source**, and the room holds the list in memory.
- **What must outlast a deploy is a row in a table.**

## The table

The room's record is everything worth keeping. In the app this recipe was run from, `lib/rooms.ts` is a JSON file standing in for a database table:

```ts title="lib/rooms.ts"
/** What a room must still hold after a deploy. */
export type RoomRecord = {
  title: string
  closed: boolean
  /** The visitor who made the room. */
  host: SessionRef | null
  options: string[]
  /** Each visitor who gave a name, by the reference of their session. */
  people: Record<string, { seat: number; name: string }>
  /** Each visitor's one vote: the option they chose. */
  votes: Record<string, string>
}
```

`createRoom(title)` answers the room's id, `findRoom(id)` answers the record or `undefined`, and `saveRoom(id, record)` writes it. The id is 16 random bytes in hex, because the link is all a visitor needs.

## The room is a machine with a key

```ts title="machines/room.ts"
type RoomContext = RoomRecord & {
  /** Who has the page open right now. Held in memory and never saved. */
  here: Record<string, 'here' | 'asleep'>
}

// A browser sends this machine nothing. Every event comes from a flow, and
// carries the reference of the session behind it, which the framework supplied.
const RoomEvents = events({
  SET_HOST: serverOnly<{ session: SessionRef }>(),
  SEAT: serverOnly<{ session: SessionRef; name: string }>(),
  ADD_OPTION: serverOnly<{ session: SessionRef; text: string }>(),
  COUNT_VOTE: serverOnly<{ session: SessionRef; option: string }>(),
  CLOSE: serverOnly<{ session: SessionRef }>(),
  ARRIVE: serverOnly<{ session: SessionRef }>(),
  LEAVE: serverOnly<{ session: SessionRef; asleep: boolean }>(),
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
    if (!record) return undefined
    return { state: record.closed ? 'closed' : 'open', context: record }
  },
  events: RoomEvents,
  // …
})
```

The emits, the default context, the states and the selectors are left out here. The states follow below.

:::danger[`load` is the guard on which rooms exist]
`access: () => true` lets in anyone, and the key is whatever a visitor types into the URL. `load` looks the id up in the table and answers `undefined` for the rest. That makes a made-up id a page that is not found, and a flow's send to it goes nowhere. Without the check every invented id would start a room.
:::

`load` also turns the row into a state, so a closed room comes back `closed`.

## A visitor's events go through their own session machine

**An id in the payload is whatever the browser chose to send, so it never says who a visitor is.** These visitors have no claims either. What names them is their session, by a `SessionRef`. A guard on the room can read it directly as [`sender().session`](/reference/machine/#reading-who-sent-the-event) when the page sends to the room. This recipe sends to the visitor's own session machine instead, which only that visitor's browser reaches, because the page also needs something of the visitor's own to read: the name they gave and whether they are the host. A flow then carries the fact to the room with the same reference:

```ts title="machines/visitor.ts"
export default defineMachine({
  name: 'Visitor',
  lifecycle: 'session',
  events: events({
    GIVE_NAME: v.object({ room, name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(40)) }),
    PROPOSE: v.object({ room, text: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)) }),
    VOTE: v.object({ room, option: v.string() }),
    END_VOTE: v.object({ room }),
    // Sent by the route that made the room, and by nothing else.
    OPENED: serverOnly<{ room: string }>(),
    // Sent by a flow: what the room holds about this visitor.
    SEATED: serverOnly<{ room: string } & Seat>(),
  }),
  // …
  states: {
    ready: {
      on: {
        OPENED: { emit: 'ROOM_OPENED' },
        GIVE_NAME: { emit: 'NAMED' },
        PROPOSE: { emit: 'PROPOSED' },
        VOTE: { emit: 'VOTED' },
        END_VOTE: { emit: 'VOTE_ENDED' },
        SEATED: (ctx, ev) => {
          ctx.seats[ev.room] = { name: ev.name, vote: ev.vote, host: ev.host }
        },
      },
    },
  },
  // …
})
```

This machine decides nothing. It announces each event as a fact, and a flow carries it on:

```ts title="flows/room.ts"
export const vote = defineFlow({
  from: Visitor,
  event: 'VOTED',
  when: (_voted, { who }) => who.session,
  send: (voted, _helpers, session) =>
    to(Room.at(voted.room), { type: 'COUNT_VOTE', session, option: voted.option }),
})

export const end = defineFlow({
  from: Visitor,
  event: 'VOTE_ENDED',
  when: (_ended, { who }) => who.session,
  send: (ended, _helpers, session) => to(Room.at(ended.room), { type: 'CLOSE', session }),
})
```

The flows for a name, a proposal and the host have the same shape.

- **`who.session` is a `SessionRef`.** The framework supplies it for the session behind the fact. No browser can, because every event that carries one is `serverOnly`.
- **It is not the session's id.** The id in the cookie is the session's credential: whoever holds it is that visitor. So no app code is handed it. The reference is a label that proves nothing, so it is safe to write in a table.
- **It stays the same for as long as the session's state is kept**, through every change of the cookie's id.
- **The room id does come from the browser.** Naming a room is what holding the link allows. What the visitor may do there is the room's to say.

## The guards on the room decide

```ts title="machines/room.ts"
COUNT_VOTE: {
  // One vote per visitor: the room holds each vote under the
  // reference of the session that cast it.
  when: (ctx, ev) =>
    ctx.people[ev.session] !== undefined &&
    ctx.votes[ev.session] === undefined &&
    ctx.options.includes(ev.option),
  do: (ctx, ev) => {
    ctx.votes[ev.session] = ev.option
  },
  emit: 'SEAT_CHANGED',
  effect: save,
},
CLOSE: {
  // Only the visitor who made the room ends the vote.
  when: (ctx, ev) => ev.session === ctx.host,
  to: 'closed',
  do: (ctx) => {
    ctx.closed = true
  },
  effect: save,
},
```

**These guards are the only thing that stops a second vote or a guest ending the room.** The page hides the buttons, and anyone can post `VOTE` or `END_VOTE` by hand. **Every event on the room is `serverOnly`.** Marked `browserAllowed`, a visitor could post `COUNT_VOTE` with any `session` they liked.

Each transition that changes the record writes it from an [effect](/guides/effects/), with `meta.key` as the room's id:

```ts title="machines/room.ts"
/** Write what must outlast the instance. Everything but `here`. */
const save = async (ctx: RoomContext, _ev: unknown, meta: { key: string }): Promise<RoomEvent | null> => {
  const { here: _here, ...record } = ctx
  await saveRoom(meta.key, record)
  return null
}
```

## Making a room

The room does not exist until its row does. So a command route writes the row, then tells the maker's session machine:

```ts title="routes/rooms.ts"
export const POST = defineApiRoute({
  machines: [Visitor],
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    const title = String(form.get('title') ?? '').trim().slice(0, 80)
    if (!title) return { directives: [{ type: 'navigate', to: '/' }] }

    const id = await createRoom(title)
    await dispatch(Visitor, { type: 'OPENED', room: id })
    return { directives: [{ type: 'navigate', to: `/r/${id}` }] }
  },
})
```

A flow carries `ROOM_OPENED` to the room as `SET_HOST`, and the guard takes the first host and no other:

```ts title="machines/room.ts"
SET_HOST: {
  when: (ctx) => ctx.host === null,
  do: (ctx, ev) => {
    ctx.host = ev.session
  },
  emit: 'SEAT_CHANGED',
  effect: save,
},
```

**`OPENED` is `serverOnly` on the session machine.** Only this route sends it, for a room it made a moment before, so no visitor can claim a room.

## Who is here

`Sessions` announces `connected` when a session opens a live page and `disconnected` when its last connection to that page goes. Both are announced for every live page in the app, so `when` picks out a room's page:

```ts title="flows/room.ts"
export const arrive = defineFlow({
  from: Sessions,
  event: 'connected',
  when: (page, { who }) => roomPage(page, who.session),
  send: (_page, _helpers, at) => to(Room.at(at.room), { type: 'ARRIVE', session: at.session }),
})

export const leave = defineFlow({
  from: Sessions,
  event: 'disconnected',
  when: (page, { who }) => roomPage(page, who.session),
  send: (page, _helpers, at) =>
    to(Room.at(at.room), { type: 'LEAVE', session: at.session, asleep: page.reason === 'asleep' }),
})

/** The facts are announced for every live page. Answer for a room's page only. */
function roomPage(page: { route: string; params: Record<string, string> }, session?: SessionRef) {
  const room = page.params.id
  return page.route === '/r/:id' && room && session ? { room, session } : undefined
}
```

The room handles arriving, leaving and giving a name the same way whether the vote is open or closed:

```ts title="machines/room.ts"
const presence = {
  ARRIVE: {
    do: (ctx: RoomContext, ev: { session: SessionRef }) => {
      ctx.here[ev.session] = 'here'
    },
    emit: 'SEAT_CHANGED',
  },
  LEAVE: (ctx: RoomContext, ev: { session: SessionRef; asleep: boolean }) => {
    if (ev.asleep) ctx.here[ev.session] = 'asleep'
    else delete ctx.here[ev.session]
  },
  SEAT: {
    when: (_ctx: RoomContext, ev: { name: string }) => ev.name.trim().length > 0,
    do: (ctx: RoomContext, ev: { session: SessionRef; name: string }) => {
      const seat = ctx.people[ev.session]?.seat ?? Object.keys(ctx.people).length + 1
      ctx.people[ev.session] = { seat, name: ev.name.trim().slice(0, 40) }
    },
    emit: 'SEAT_CHANGED',
    effect: save,
  },
} as const
```

`asleep` is a hidden tab and `offline` is anything else, such as a closed tab. Someone asleep stays on the list and the page dims the name. Someone offline comes off it. Three rules hold:

- **It is never persisted.** The machine has `load` and no `persist`, and `save` leaves `here` out.
- **A restart refills it.** A restart drops every connection and announces nothing. Each open page reconnects and is announced as `connected` again.
- **It is this process's alone**, like every live connection.

[Who is on a page](/guides/flows/#who-is-on-a-page) has the timing.

## The page

No page is given a session's reference, so a page cannot pick its own visitor out of the room. The room tells the visitor instead. `SEAT_CHANGED` carries what the room holds about the session behind the event (a name, a vote, whether they are the host), and a flow hands it to that visitor's session machine:

```ts title="flows/room.ts"
export const seat = defineFlow({
  from: Room,
  event: 'SEAT_CHANGED',
  send: (seat, { who }) => to(Visitor, { type: 'SEATED', room: who.key, ...seat }),
})
```

A flow reaches a session machine in the session the fact came from, and in no other. `ARRIVE` announces it too, so a visitor whose session machine started over after a deploy is told again when their page connects.

The page names its room from the URL and reads both machines. The forms, the options and the styles are left out:

```astro title="routes/r/[id].stator"
---
// @stator live
import Room from '../../machines/room.ts'
import Visitor from '../../machines/visitor.ts'
import Layout from '../../templates/layout.stator'

const [room, visitor] = Stator.machines((request) => [Room.at(request.params.id), Visitor])
const id = Stator.request.params.id ?? ''
---
<Layout>
  <h2>Here now</h2>
  <ul class="here">
    {each(
      read(room, (r) => r.present),
      (person) => (
        <li class={read(person, (p) => (p.asleep ? 'asleep' : ''))}>{read(person, (p) => p.name)}</li>
      ),
      { key: (person) => person.seat },
    )}
  </ul>

  {match(read(room, (r) => (r.closed ? 'closed' : 'open')), {
    open: () => (
      <div>
        {when(read(visitor, (v) => v.seat(id).host), () => (
          <button class="btn btn-primary" on:click={() => visitor.send({ type: 'END_VOTE', room: id })}>End the vote</button>
        ))}
      </div>
    ),
    closed: () => (
      <p class="winner">The vote is over. We are doing: <strong>{read(room, (r) => r.winner?.text ?? 'nothing')}</strong></p>
    ),
  })}
</Layout>
```

The list is keyed by a seat number the room hands out.

## Ending it

The host ends the vote, the room moves to `closed`, and every open page is patched to show the winner.

```ts title="machines/room.ts"
// Not `final`: the link goes on showing the winner and who is here.
closed: { on: presence },
```

**`closed` is an ordinary state, and not `final: true`.** A [final state](/guides/shared-machines/#an-instance-that-is-finished) takes no more events, and the next reach of its key starts another instance. Run with `final: true`, this room froze its list when it closed: someone who opened the link later was never shown, and someone who left never came off. Keep `final` for a key that should start afresh.

## What lives where

| What | Where | Why |
| --- | --- | --- |
| the title, the options, the votes, the names and the host | the rooms table | losing them is an incident |
| who is here | the room's context, in memory | it is true of this process and this minute |
| what the room holds about me | the visitor's session machine | a copy for display, refilled by `SEATED` |

`persist: true` alone is not enough for the votes. A saved snapshot is [discarded when the machine's code changes](/guides/persistence/#what-survives-a-deploy), so a deploy that touches `room.ts` would empty every room.

## What to watch for

- **The host is a session, not a person.** A host whose session expires, or who opens the link on another device, is a stranger to the room. `sessions.ttlSeconds` sets how long a session is kept.
- **A refusal by the room does not reach the browser.** The visitor's event committed on their session machine, and the room's refusal is only logged.
- **The page's copy is not the rule.** After a deploy that changes `visitor.ts`, the first render asks for a name again until `SEATED` arrives. The room still holds the name and the vote.
- **`save` writes the whole record.** In a database, write one row for each vote, so two writes that finish out of order cannot undo each other.
- **A session that ends with the page open comes off the list.** `Sessions` announces `disconnected` for each page it had open, with the reason `offline`, and then `ended`. The same flow that hears a closed tab hears it.

## When not to reach for this

- **Visitors are signed in.** Let `access` read the claims, keep votes by the account's id, and guard on [`sender()`](/guides/shared-machines/#what-a-browser-may-send). The page can then send to the room directly.
- **Everybody sees one thing.** That is a shared machine with no key, as the `live-poll` example keeps its polls.

import { defineFlow, type SessionRef, Sessions, to } from '@statorjs/stator/server'
import Room from '../machines/room.ts'
import Visitor from '../machines/visitor.ts'

// Who is here: a session opened the room's page, or its last connection to
// that page went. The room reads whose session it was from `sender()`, as it
// does for an event the page sends.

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

// The room answers the visitor. What it now holds about them goes to their
// own session machine, which is what their page reads. The flow has the
// session's reference and the room's selector takes one, so no page ever
// holds it.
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

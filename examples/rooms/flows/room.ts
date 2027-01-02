import { defineFlow, Sessions, to } from '@statorjs/stator/server'
import Room from '../machines/room.ts'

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

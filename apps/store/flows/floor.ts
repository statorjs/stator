import { defineFlow, Sessions, to } from '@statorjs/stator/server'
import FloorMachine from '../machines/floor.ts'

// Who is in the shop. `Sessions` announces a session opening a live page and
// its last connection to that page going, once for each page. A hidden tab
// is announced as gone as well, so the count is of people looking now.

export const arrived = defineFlow({
  from: Sessions,
  event: 'connected',
  when: (_page, { who }) => who.session,
  send: (_page, _helpers, session) => to(FloorMachine, { type: 'ARRIVED', session }),
})

export const left = defineFlow({
  from: Sessions,
  event: 'disconnected',
  when: (_page, { who }) => who.session,
  send: (_page, _helpers, session) => to(FloorMachine, { type: 'LEFT', session }),
})

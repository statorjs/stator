import { defineFlow, Sessions, to } from '../../../../src/engine/flow.ts'
import Room from '../machines/room.ts'

export const joined = defineFlow({
  from: Sessions,
  event: 'connected',
  when: (_page, { who }) => who.session,
  send: (page, { who }, session) =>
    to(Room, {
      type: 'JOINED',
      session,
      route: page.route,
      id: page.params.id ?? '',
      user: who.claims<{ userId: string }>()?.userId ?? null,
    }),
})

export const left = defineFlow({
  from: Sessions,
  event: 'disconnected',
  when: (_page, { who }) => who.session,
  send: (page, _helpers, session) =>
    to(Room, { type: 'LEFT', session, id: page.params.id ?? '', reason: page.reason }),
})

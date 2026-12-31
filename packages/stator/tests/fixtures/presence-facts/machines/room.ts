import { defineMachine, events, type SessionRef, serverOnly } from '../../../../src/engine/index.ts'

/** Who the server has heard arrive and leave, in the order it heard. */
export default defineMachine({
  name: 'RoomMachine',
  lifecycle: 'shared',
  events: events({
    JOINED: serverOnly<{ session: SessionRef; route: string; id: string; user: string | null }>(),
    LEFT: serverOnly<{ session: SessionRef; id: string; reason: string }>(),
  }),
  context: { log: [] as string[], sessions: [] as string[] },
  initial: 'open',
  states: {
    open: {
      on: {
        JOINED: (ctx, ev) => {
          ctx.log.push(`joined ${ev.route} ${ev.id} ${ev.user ?? 'anonymous'}`)
          ctx.sessions.push(ev.session)
        },
        LEFT: (ctx, ev) => {
          ctx.log.push(`left ${ev.id} ${ev.reason}`)
          ctx.sessions.push(ev.session)
        },
      },
    },
  },
  selectors: {},
})

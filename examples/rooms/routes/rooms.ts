import { defineApiRoute } from '@statorjs/stator/server'
import { createRoom } from '../lib/rooms.ts'
import Room from '../machines/room.ts'

/** Make a room, then tell it who made it. The event is sent for the person
 *  behind this request, so the room reads their session from `sender()`. */
export const POST = defineApiRoute({
  handler: async (request, { dispatch }) => {
    const form = await request.formData()
    const title = String(form.get('title') ?? '').trim().slice(0, 80)
    if (!title) return { directives: [{ type: 'navigate', to: '/' }] }

    const id = await createRoom(title)
    await dispatch(Room.at(id), { type: 'SET_HOST' })
    return { directives: [{ type: 'navigate', to: `/r/${id}` }] }
  },
})

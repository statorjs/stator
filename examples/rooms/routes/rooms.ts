import { defineApiRoute } from '@statorjs/stator/server'
import * as v from 'valibot'
import { PRESET_IDS } from '../lib/presets.ts'
import { createRoom } from '../lib/rooms.ts'
import Room from '../machines/room.ts'

/** Make a room from one of the ready-made questions, then tell it who made
 *  it. The event is sent for the person behind this request, so the room
 *  reads their session from `sender()`. */
export const POST = defineApiRoute({
  // The question is picked from a list. Nothing a visitor types is kept.
  body: v.object({ preset: v.picklist(PRESET_IDS) }),
  handler: async (request, { dispatch }) => {
    const id = await createRoom(request.body.preset)
    await dispatch(Room.at(id), { type: 'SET_HOST' })
    return { directives: [{ type: 'navigate', to: `/r/${id}` }] }
  },
})

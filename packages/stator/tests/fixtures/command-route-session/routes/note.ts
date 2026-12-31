import { defineApiRoute } from '../../../../src/server/index.ts'
import Notes from '../machines/notes.ts'

export const POST = defineApiRoute({
  machines: [Notes],
  handler: async (_request, { dispatch }) => {
    await dispatch(Notes, { type: 'ADD' })
    return { directives: [] }
  },
})

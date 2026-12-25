import { defineApiRoute } from '../../../../src/server/routing.ts'
import Desk from '../machines/desk.ts'

// Sets the claims and sends in one request: the guard reads the claims the
// handler has just set, before they are saved.
export const POST = defineApiRoute({
  machines: [Desk],
  handler: async (_request, { setClaims, dispatch }) => {
    setClaims({ role: 'admin' })
    await dispatch(Desk, { type: 'SAVE' })
    return { directives: [] }
  },
})

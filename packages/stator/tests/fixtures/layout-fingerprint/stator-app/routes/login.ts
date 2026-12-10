import { defineApiRoute } from '../../../../../src/server/routing.ts'
import Auth from '../../machines/auth.ts'

export const POST = defineApiRoute({
  machines: [Auth],
  handler: async (_request, h) => {
    await h.dispatch(Auth, { type: 'LOGIN' })
    h.setClaims({ userId: 'u1' })
    h.rotateSession()
    return { directives: [] }
  },
})

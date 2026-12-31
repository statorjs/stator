import { defineApiRoute } from '../../../../src/server/routing.ts'

// Signs in with a rotation: the session keeps what it had, under a new id.
export const POST = defineApiRoute({
  machines: [],
  handler: async (_request, { setClaims, rotateSession }) => {
    setClaims({ userId: 'u1' })
    rotateSession()
    return { directives: [] }
  },
})

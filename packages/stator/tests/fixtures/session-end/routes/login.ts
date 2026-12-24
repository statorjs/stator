import { defineApiRoute } from '../../../../src/server/routing.ts'

// Signs in with a rotation and answers the ids the handler was given: the one
// the request arrived with and the one the session moves to.
export const POST = defineApiRoute({
  machines: [],
  handler: async (_request, { sid, setClaims, rotateSession }) => {
    setClaims({ userId: 'u1' })
    const next = rotateSession()
    return Response.json({ sid, next, again: rotateSession() })
  },
})

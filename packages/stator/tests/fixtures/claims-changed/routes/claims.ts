import { defineApiRoute } from '../../../../src/server/routing.ts'

// Writes the session's claims with no rotation: `?as=` names the user, and
// with none the claims are cleared.
export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { setClaims, clearClaims }) => {
    const as = request.query.as
    if (typeof as === 'string') setClaims({ userId: as })
    else clearClaims()
    return { directives: [] }
  },
})

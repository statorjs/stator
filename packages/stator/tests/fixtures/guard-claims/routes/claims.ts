import { defineApiRoute } from '../../../../src/server/routing.ts'

// Writes the session's claims: `?role=` names the role.
export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { setClaims }) => {
    setClaims({ role: String(request.query.role) })
    return { directives: [] }
  },
})

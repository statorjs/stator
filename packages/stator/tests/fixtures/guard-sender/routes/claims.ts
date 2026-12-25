import { defineApiRoute } from '../../../../src/server/routing.ts'

export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { setClaims }) => {
    setClaims({ role: String(request.query.role) })
    return { directives: [] }
  },
})

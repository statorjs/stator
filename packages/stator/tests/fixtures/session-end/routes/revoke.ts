import { defineApiRoute } from '../../../../src/server/routing.ts'

// Ends the session `?sid=` names, as an admin's "sign this device out" would.
export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { revokeSession }) => {
    await revokeSession(String(request.query.sid))
    return { directives: [] }
  },
})

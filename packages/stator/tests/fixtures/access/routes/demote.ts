import { defineApiRoute } from '../../../../src/server/routing.ts'

// The session goes on, and its claims change under it: no rotation.
export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { setClaims }) => {
    const form = await request.formData()
    setClaims({ role: String(form.get('role')) })
    return { directives: [] }
  },
})

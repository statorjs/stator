import { defineApiRoute } from '../../../../src/server/routing.ts'

export const POST = defineApiRoute({
  machines: [],
  handler: async (request, { setClaims, rotateSession }) => {
    const form = await request.formData()
    setClaims({ role: String(form.get('role')) })
    rotateSession()
    return { directives: [] }
  },
})

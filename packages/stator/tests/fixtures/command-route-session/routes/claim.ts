import { defineApiRoute } from '../../../../src/server/index.ts'

export const POST = defineApiRoute({
  handler: async (_request, { setClaims }) => {
    setClaims({ userId: 7 })
    return { directives: [] }
  },
})

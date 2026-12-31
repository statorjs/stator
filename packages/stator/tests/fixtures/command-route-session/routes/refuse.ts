import { defineApiRoute } from '../../../../src/server/index.ts'

export const POST = defineApiRoute({
  handler: async () => ({ refusal: { code: 'nope', message: 'No.' } }),
})

import { defineApiRoute } from '../../../../src/server/routing.ts'

// A handler that refuses on its own account: it writes no source.
export const POST = defineApiRoute({
  handler: async () => ({
    refusal: { code: 'not-signed-in', message: 'Sign in first.' },
  }),
})

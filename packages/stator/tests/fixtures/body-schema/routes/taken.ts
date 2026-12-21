import { defineApiRoute } from '../../../../src/server/routing.ts'

// A handler that passes a refusal on, as it would a guard's from `dispatch`.
export const POST = defineApiRoute({
  handler: async () => ({
    refusal: {
      code: 'taken',
      source: 'guard' as const,
      issues: [{ path: ['email'], message: 'Already in use.' }],
    },
  }),
})

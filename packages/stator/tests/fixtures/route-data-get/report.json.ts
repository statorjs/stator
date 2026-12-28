import { defineDataRoute } from '../../../src/server/routing.ts'

export const GET = defineDataRoute({
  handler: () => ({ ok: true }),
})

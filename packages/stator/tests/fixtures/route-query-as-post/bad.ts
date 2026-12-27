import { defineDataRoute } from '../../../src/server/routing.ts'

// Deliberately wrong: a data route exported as POST. The
// declared method must match the export name.
export const POST = defineDataRoute({
  handler: () => ({ nope: true }),
})

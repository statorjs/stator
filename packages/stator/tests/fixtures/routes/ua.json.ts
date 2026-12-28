import { defineDataRoute } from '../../../src/server/routing.ts'

/** A data route that reads a request header. */
export const GET = defineDataRoute({
  handler: (request) => ({ ua: request.headers.get('user-agent') ?? null }),
})

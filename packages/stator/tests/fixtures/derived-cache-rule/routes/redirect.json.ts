import { defineDataRoute } from '../../../../src/server/routing.ts'

export const GET = defineDataRoute({
  handler: () => new Response(null, { status: 302, headers: { location: '/plain.json' } }),
})

import { defineDataRoute } from '../../../../src/server/routing.ts'

export const GET = defineDataRoute({
  handler: () =>
    new Response('{"hand":true}', {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=5' },
    }),
})

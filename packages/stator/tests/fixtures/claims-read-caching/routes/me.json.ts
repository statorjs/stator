import { defineDataRoute } from '../../../../src/server/routing.ts'

export const GET = defineDataRoute({
  handler: (request) => ({ user: request.claims<{ userId: string }>()?.userId ?? null }),
})

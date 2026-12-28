import { defineApiRoute, defineDataRoute } from '../../../src/server/routing.ts'
import Board from '../machines/board.ts'

// Data GET route: extensionless URL, plain-value return → JSON.
export const GET = defineDataRoute({
  machines: [Board],
  handler: (_request, { machines }: any) => ({
    total: machines.BoardMachine.total,
  }),
})

// Coexists with a command in the same file — one URL, two capabilities.
export const POST = defineApiRoute({
  handler: () => ({ directives: [] }),
})

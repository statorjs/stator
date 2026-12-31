import { defineApiRoute } from '../../../../src/server/index.ts'
import Ledger from '../machines/ledger.ts'

// Sent for the person behind the request, to a machine they may reach.
export const POST = defineApiRoute({
  handler: async (_request, { dispatch }) => {
    await dispatch(Ledger, { type: 'NOTED' })
    return { directives: [] }
  },
})

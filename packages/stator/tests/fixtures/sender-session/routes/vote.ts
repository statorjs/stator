import { defineApiRoute } from '../../../../src/server/index.ts'
import Ballot from '../machines/ballot.ts'

// A command route that sends the event for the person behind the request.
export const POST = defineApiRoute({
  handler: async (_request, { dispatch }) => {
    const { committed, refusal } = await dispatch(Ballot, { type: 'VOTE' })
    return new Response(committed ? 'counted' : (refusal?.code ?? 'no'), { status: 200 })
  },
})

import { defineApiRoute } from '../../../../src/server/routing.ts'
import Desk from '../machines/desk.ts'

// Forwards a parsed request body, as a form handler does, and answers with
// what `dispatch` returned.
export const POST = defineApiRoute({
  machines: [Desk],
  handler: async (request, { dispatch }) => {
    const body = (await request.json()) as { name: string; seats: number }
    const result = await dispatch(Desk, { type: 'REGISTER', ...body })
    return Response.json(result, { status: result.refusal ? 422 : 200 })
  },
})

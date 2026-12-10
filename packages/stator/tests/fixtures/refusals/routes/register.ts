import { defineApiRoute } from '../../../../src/server/routing.ts'
import Desk from '../machines/desk.ts'

// Answers with what `dispatch` returned, as a handler that forwards a
// refusal would.
export const POST = defineApiRoute({
  machines: [Desk],
  handler: async (request, { dispatch }) => {
    const { email } = (await request.json()) as { email: string }
    const result = await dispatch(Desk, { type: 'REGISTER', email })
    return Response.json(result, { status: result.refusal ? 422 : 200 })
  },
})

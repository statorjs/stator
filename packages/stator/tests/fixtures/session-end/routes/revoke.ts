import { defineApiRoute } from '../../../../src/server/routing.ts'
import { system } from '../../../../src/server/shared-dispatch.ts'
import GateMachine from '../machines/gate.ts'

// Ends the sessions of the person `?user=` names, as an admin's "sign this
// person out" would: the gate is told, and a flow ends them.
export const POST = defineApiRoute({
  machines: [GateMachine],
  handler: async (request, { dispatch }) => {
    await dispatch(GateMachine, { type: 'CUT', userId: String(request.query.user) }, { as: system })
    return { directives: [] }
  },
})

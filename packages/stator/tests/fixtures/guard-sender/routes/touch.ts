import { defineApiRoute } from '../../../../src/server/routing.ts'
import { system } from '../../../../src/server/shared-dispatch.ts'
import Gate from '../machines/gate.ts'

// Sends for the person whose request it is, unless the query says the event
// is the system's own or names another role to send for.
export const POST = defineApiRoute({
  machines: [Gate],
  handler: async (request, { dispatch, setClaims }) => {
    const { as, ask, promote } = request.query
    if (promote) setClaims({ role: String(promote) })
    const opts =
      as === 'system'
        ? { as: system }
        : as === 'nobody'
          ? { as: undefined }
          : as
            ? { as: { role: as } }
            : undefined
    if (ask) await dispatch(Gate, { type: 'ASK', name: String(ask) }, opts)
    else await dispatch(Gate, { type: 'TOUCH' }, opts)
    return { directives: [] }
  },
})
